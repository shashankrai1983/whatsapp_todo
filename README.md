# WhatsApp Todo Bot

A team-based todo application that works entirely through WhatsApp, powered by Evolution API (Baileys) with AI-powered features.

## Features

- **Todo Management**: Create, list, complete, edit, and delete todos via WhatsApp commands
- **Team Collaboration**: Create teams, invite members, assign tasks
- **Smart Reminders**: One-time, recurring, and auto-escalating reminders
- **Interactive UI**: WhatsApp buttons and list messages for easy navigation
- **AI-Powered Search** (coming soon): Semantic search using embeddings
- **Offline-First**: Works without connectivity, syncs when online

## Quick Start

### Prerequisites

- Docker and Docker Compose
- Node.js 20+ (for local development)
- A WhatsApp number to connect as the bot

### Setup

1. Clone the repository:

   ```bash
   git clone https://github.com/shashankrai1983/whatsapp_todo.git
   cd whatsapp_todo
   ```

2. Copy environment file and configure:

   ```bash
   cp .env.example .env
   # Edit .env with your settings
   ```

3. Start all services:

   ```bash
   docker-compose up -d
   ```

4. Connect WhatsApp by scanning the QR code:
   - Open http://localhost:8080/manager (Evolution API dashboard)
   - Create instance named "todobot"
   - Scan the QR code with your WhatsApp

5. Test the bot:
   - Send `!help` to the connected WhatsApp number

## Commands

### Todo Commands

| Command             | Description           |
| ------------------- | --------------------- |
| `!add <title>`      | Add a new todo        |
| `!list`             | List pending todos    |
| `!list done`        | List completed todos  |
| `!done <#>`         | Mark todo as complete |
| `!delete <#>`       | Delete a todo         |
| `!edit <#> <title>` | Edit todo title       |
| `!view <#>`         | View todo details     |

### Modifiers

- `@category` - Add category (e.g., `!add Buy milk @shopping`)
- `!high` / `!low` - Set priority (e.g., `!add Urgent task !high`)

### Team Commands

| Command               | Description         |
| --------------------- | ------------------- |
| `!team create <name>` | Create a new team   |
| `!team list`          | List your teams     |
| `!join <code>`        | Join team with code |

### System Commands

| Command | Description          |
| ------- | -------------------- |
| `!help` | Show all commands    |
| `!menu` | Quick action buttons |

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                     WhatsApp Todo Bot                        │
├─────────────────────────────────────────────────────────────┤
│  Evolution API (8080) ◄──► Backend API (3000)               │
│       │                          │                           │
│       │                    ┌─────┴─────┐                    │
│       │                    │           │                    │
│  WhatsApp Web         PostgreSQL    Redis                   │
│  (Baileys)              (Data)     (Queue)                  │
│                                        │                    │
│                                   BullMQ Workers            │
│                              (Reminders, Media, Cleanup)    │
└─────────────────────────────────────────────────────────────┘
```

## Development

### Local Development

```bash
# Install dependencies
npm install

# Generate Prisma client
npx prisma generate

# Run in development mode
npm run dev

# Run workers
npm run worker:dev
```

### Project Structure

```
src/
├── config/        # Configuration management
├── handlers/      # Message handlers (webhook, commands, buttons)
├── routes/        # Express routes
├── services/      # Business logic (todo, team, user, evolution)
├── utils/         # Utilities (logger, db)
├── workers/       # BullMQ workers
└── index.ts       # Application entry point
```

### Environment Variables

| Variable             | Description                      |
| -------------------- | -------------------------------- |
| `POSTGRES_USER`      | PostgreSQL username              |
| `POSTGRES_PASSWORD`  | PostgreSQL password              |
| `POSTGRES_DB`        | Database name                    |
| `EVOLUTION_API_KEY`  | Evolution API key                |
| `EVOLUTION_INSTANCE` | Instance name (default: todobot) |
| `WEBHOOK_SECRET`     | Webhook authentication secret    |
| `OPENAI_API_KEY`     | OpenAI API key (for AI features) |

## API Endpoints

### Health Check

```
GET /health
```

### Webhook (Evolution API)

```
POST /webhook/evolution
Header: x-api-key: <WEBHOOK_SECRET>
```

### REST API

```
GET    /api/todos         # List todos
POST   /api/todos         # Create todo
GET    /api/todos/:id     # Get todo
PATCH  /api/todos/:id     # Update todo
DELETE /api/todos/:id     # Delete todo

POST   /api/teams         # Create team
POST   /api/teams/join    # Join team
GET    /api/teams/:id     # Get team
```

## Monitoring

### Bull Board (Queue Dashboard)

Enable monitoring profile:

```bash
docker-compose --profile monitoring up -d
```

Access at http://localhost:3001

## License

MIT
