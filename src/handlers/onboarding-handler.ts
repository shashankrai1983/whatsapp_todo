import type { ParsedMessage } from "./webhook.js";
import { createChildLogger } from "../utils/logger.js";
import { evolutionApi } from "../services/evolution.js";
import { userService } from "../services/user.js";
import { cache } from "../utils/redis.js";

const logger = createChildLogger("onboarding");

// Onboarding conversation states
type OnboardingStep =
  | "welcome"
  | "name"
  | "timezone"
  | "tutorial_prompt"
  | "tutorial"
  | "complete";

interface OnboardingState {
  step: OnboardingStep;
  name?: string;
  timezone?: string;
  tutorialStep?: number;
}

const ONBOARDING_TTL = 3600; // 1 hour to complete onboarding

// Tutorial steps
const tutorialSteps = [
  {
    message: `*Step 1: Creating a Todo*

Let's add your first todo! Try typing:
*!add Buy groceries*

This creates a simple todo. You can also add details:
• *!add Meeting tomorrow @work !high* - with category and priority
• *!add Call mom Friday 3pm* - with a due date`,
    prompt:
      "Type !add <your task> to continue, or type *skip* to skip the tutorial.",
  },
  {
    message: `*Step 2: Viewing Your Todos*

Great! Now let's see your todo list. Type:
*!list*

This shows all your pending todos with their numbers.`,
    prompt: "Type *!list* to see your todos, or type *skip* to skip.",
  },
  {
    message: `*Step 3: Completing Todos*

When you finish a task, mark it done with its number:
*!done 1*

This marks todo #1 as complete.`,
    prompt: "Type *!done <#>* to complete a todo, or type *skip* to skip.",
  },
  {
    message: `*Step 4: Setting Reminders*

Never forget a task! Set reminders:
*!remind 1 tomorrow 9am* - One-time reminder
*!remind 1 daily 9am* - Daily reminder

You'll get a WhatsApp message when it's time!`,
    prompt: "Try setting a reminder, or type *done* to finish the tutorial.",
  },
];

class OnboardingHandler {
  private getStateKey(phoneNumber: string): string {
    return `onboarding:${phoneNumber}`;
  }

  async getState(phoneNumber: string): Promise<OnboardingState | null> {
    return cache.get<OnboardingState>(this.getStateKey(phoneNumber));
  }

  async setState(phoneNumber: string, state: OnboardingState): Promise<void> {
    await cache.set(this.getStateKey(phoneNumber), state, ONBOARDING_TTL);
  }

  async clearState(phoneNumber: string): Promise<void> {
    await cache.delete(this.getStateKey(phoneNumber));
  }

  async shouldOnboard(phoneNumber: string): Promise<boolean> {
    const user = await userService.findOrCreate(phoneNumber);
    if (user.onboarded) return false;

    // Check if already in onboarding
    const state = await this.getState(phoneNumber);
    return state !== null || !user.onboarded;
  }

  async startOnboarding(message: ParsedMessage): Promise<void> {
    const { phoneNumber, from } = message;

    logger.info({ phoneNumber }, "Starting onboarding for new user");

    await this.setState(phoneNumber, { step: "name" });

    const welcomeText = `👋 *Welcome to WhatsApp Todo Bot!*

I'm here to help you stay organized. Let's get you set up in 30 seconds!

*What's your name?*
(Just type your name, or type *skip* to use your phone number)`;

    await evolutionApi.sendText({
      to: from,
      text: welcomeText,
    });
  }

  async handleMessage(message: ParsedMessage): Promise<boolean> {
    const { phoneNumber, text } = message;
    const input = text?.trim() ?? "";

    // Allow all commands to pass through to command handler
    // Exception: !skip and !done are handled by onboarding
    if (
      input.startsWith("!") &&
      !["!skip", "!done"].includes(input.toLowerCase())
    ) {
      return false;
    }

    // Check if user is in onboarding
    const state = await this.getState(phoneNumber);
    if (!state) {
      // Check if new user needs onboarding
      const user = await userService.findOrCreate(phoneNumber);
      if (!user.onboarded) {
        await this.startOnboarding(message);
        return true;
      }
      return false;
    }

    logger.debug(
      { phoneNumber, step: state.step, input },
      "Processing onboarding step",
    );

    switch (state.step) {
      case "name":
        await this.handleNameStep(message, state, input);
        break;

      case "timezone":
        await this.handleTimezoneStep(message, state, input);
        break;

      case "tutorial_prompt":
        await this.handleTutorialPrompt(message, state, input);
        break;

      case "tutorial":
        await this.handleTutorialStep(message, state, input);
        break;

      default:
        return false;
    }

    return true;
  }

  private async handleNameStep(
    message: ParsedMessage,
    state: OnboardingState,
    input: string,
  ): Promise<void> {
    const { phoneNumber, from } = message;

    if (input.toLowerCase() === "skip") {
      state.name = undefined;
    } else if (input.length > 0 && input.length <= 100) {
      state.name = input;
      await userService.updateName(phoneNumber, input);
    } else if (input.length > 100) {
      await evolutionApi.sendText({
        to: from,
        text: "That name is too long! Please enter a shorter name (max 100 characters).",
      });
      return;
    } else {
      await evolutionApi.sendText({
        to: from,
        text: "Please enter your name, or type *skip* to continue.",
      });
      return;
    }

    // Move to timezone step
    state.step = "timezone";
    await this.setState(phoneNumber, state);

    const greeting = state.name ? `Nice to meet you, *${state.name}*! ` : "";

    await evolutionApi.sendButtons({
      to: from,
      text: `${greeting}*What's your timezone?*

This helps me send reminders at the right time.`,
      buttons: [
        { buttonId: "tz_asia_kolkata", buttonText: "India (IST)" },
        { buttonId: "tz_america_ny", buttonText: "US Eastern" },
        { buttonId: "tz_other", buttonText: "Other" },
      ],
    });
  }

  private async handleTimezoneStep(
    message: ParsedMessage,
    state: OnboardingState,
    input: string,
  ): Promise<void> {
    const { phoneNumber, from } = message;
    let timezone = "UTC";

    // Check for button responses handled separately
    if (input.toLowerCase() === "skip") {
      timezone = "UTC";
    } else if (
      input.toLowerCase().includes("india") ||
      input.toLowerCase().includes("ist")
    ) {
      timezone = "Asia/Kolkata";
    } else if (
      input.toLowerCase().includes("eastern") ||
      input.toLowerCase().includes("new york")
    ) {
      timezone = "America/New_York";
    } else if (
      input.toLowerCase().includes("pacific") ||
      input.toLowerCase().includes("los angeles")
    ) {
      timezone = "America/Los_Angeles";
    } else if (
      input.toLowerCase().includes("london") ||
      input.toLowerCase().includes("gmt")
    ) {
      timezone = "Europe/London";
    } else if (input.toLowerCase().includes("dubai")) {
      timezone = "Asia/Dubai";
    } else if (input.toLowerCase() === "utc") {
      timezone = "UTC";
    } else {
      // Try to match timezone input directly
      const validTimezones = Intl.supportedValuesOf("timeZone");
      const match = validTimezones.find(
        (tz) => tz.toLowerCase() === input.toLowerCase(),
      );
      if (match) {
        timezone = match;
      } else {
        await evolutionApi.sendText({
          to: from,
          text: `I didn't recognize that timezone.

Common options:
• India (IST)
• US Eastern
• US Pacific
• London (GMT)
• Dubai

Or type a timezone like *Asia/Kolkata* or *America/New_York*, or type *skip* to use UTC.`,
        });
        return;
      }
    }

    state.timezone = timezone;
    await userService.updateTimezone(phoneNumber, timezone);

    // Move to tutorial prompt
    state.step = "tutorial_prompt";
    await this.setState(phoneNumber, state);

    await evolutionApi.sendButtons({
      to: from,
      text: `*Timezone set to ${timezone}!*

Would you like a quick tutorial? It takes about 2 minutes and shows you the basics.`,
      buttons: [
        { buttonId: "tutorial_yes", buttonText: "Yes, show me!" },
        { buttonId: "tutorial_skip", buttonText: "Skip, I'll explore" },
      ],
    });
  }

  private async handleTutorialPrompt(
    message: ParsedMessage,
    state: OnboardingState,
    input: string,
  ): Promise<void> {
    const { phoneNumber, from } = message;
    const lowerInput = input.toLowerCase();

    if (
      lowerInput === "yes" ||
      lowerInput.includes("show") ||
      lowerInput.includes("tutorial")
    ) {
      // Start tutorial
      state.step = "tutorial";
      state.tutorialStep = 0;
      await this.setState(phoneNumber, state);
      await this.sendTutorialStep(from, 0);
    } else if (
      lowerInput === "skip" ||
      lowerInput === "no" ||
      lowerInput.includes("explore")
    ) {
      // Complete onboarding
      await this.completeOnboarding(message);
    } else {
      await evolutionApi.sendText({
        to: from,
        text: "Would you like the tutorial? Type *yes* for the tutorial or *skip* to start using the bot.",
      });
    }
  }

  private async handleTutorialStep(
    message: ParsedMessage,
    state: OnboardingState,
    input: string,
  ): Promise<void> {
    const { phoneNumber, from } = message;
    const currentStep = state.tutorialStep ?? 0;
    const lowerInput = input.toLowerCase();

    if (lowerInput === "skip" || lowerInput === "done") {
      await this.completeOnboarding(message);
      return;
    }

    // Progress to next step
    const nextStep = currentStep + 1;
    if (nextStep >= tutorialSteps.length) {
      await this.completeOnboarding(message);
      return;
    }

    state.tutorialStep = nextStep;
    await this.setState(phoneNumber, state);
    await this.sendTutorialStep(from, nextStep);
  }

  private async sendTutorialStep(to: string, stepIndex: number): Promise<void> {
    const step = tutorialSteps[stepIndex];
    if (!step) return;

    await evolutionApi.sendText({
      to,
      text: `${step.message}\n\n${step.prompt}`,
    });
  }

  private async completeOnboarding(message: ParsedMessage): Promise<void> {
    const { phoneNumber, from } = message;

    await userService.markOnboarded(phoneNumber);
    await this.clearState(phoneNumber);

    logger.info({ phoneNumber }, "Onboarding completed");

    const user = await userService.findOrCreate(phoneNumber);
    const greeting = user.name ? `${user.name}, you` : "You";

    await evolutionApi.sendText({
      to: from,
      text: `*${greeting}'re all set!*

*Quick Start:*
• !add <task> - Add a todo
• !list - View your todos
• !help - Full command list
• !menu - Quick actions

*First Step:*
Create a team with *!team create <name>* or join one with *!join <code>*

Happy organizing! 📝`,
    });
  }

  // Handle button responses for onboarding
  async handleButtonResponse(
    message: ParsedMessage,
    buttonId: string,
  ): Promise<boolean> {
    const { phoneNumber, from } = message;
    const state = await this.getState(phoneNumber);
    if (!state) return false;

    logger.debug(
      { phoneNumber, buttonId, step: state.step },
      "Handling onboarding button",
    );

    // Timezone buttons
    if (state.step === "timezone") {
      let timezone = "UTC";
      switch (buttonId) {
        case "tz_asia_kolkata":
          timezone = "Asia/Kolkata";
          break;
        case "tz_america_ny":
          timezone = "America/New_York";
          break;
        case "tz_other":
          await evolutionApi.sendText({
            to: from,
            text: `Please type your timezone:

Common formats:
• America/New_York
• Europe/London
• Asia/Tokyo
• Australia/Sydney

Or type *skip* to use UTC.`,
          });
          return true;
      }

      state.timezone = timezone;
      await userService.updateTimezone(phoneNumber, timezone);

      // Move to tutorial prompt
      state.step = "tutorial_prompt";
      await this.setState(phoneNumber, state);

      await evolutionApi.sendButtons({
        to: from,
        text: `*Timezone set to ${timezone}!*

Would you like a quick tutorial? It takes about 2 minutes and shows you the basics.`,
        buttons: [
          { buttonId: "tutorial_yes", buttonText: "Yes, show me!" },
          { buttonId: "tutorial_skip", buttonText: "Skip, I'll explore" },
        ],
      });
      return true;
    }

    // Tutorial prompt buttons
    if (state.step === "tutorial_prompt") {
      if (buttonId === "tutorial_yes") {
        state.step = "tutorial";
        state.tutorialStep = 0;
        await this.setState(phoneNumber, state);
        await this.sendTutorialStep(from, 0);
      } else if (buttonId === "tutorial_skip") {
        await this.completeOnboarding(message);
      }
      return true;
    }

    return false;
  }
}

export const onboardingHandler = new OnboardingHandler();
