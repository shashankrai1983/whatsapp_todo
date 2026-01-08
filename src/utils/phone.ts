/**
 * Phone number normalization utilities
 * Ensures consistent E.164-like format for storage and comparison
 */

/**
 * Normalize a phone number to consistent format
 * - Removes all non-digit characters
 * - Handles common formats (with/without +, spaces, dashes)
 * - Assumes India (+91) for 10-digit numbers
 *
 * @param phone - Raw phone number string
 * @returns Normalized phone number (digits only, with country code)
 */
export function normalizePhoneNumber(phone: string): string {
  // Remove all non-digits
  const digits = phone.replace(/\D/g, "");

  // Handle empty or invalid
  if (!digits || digits.length < 10) {
    return digits;
  }

  // If 10 digits, assume India country code
  if (digits.length === 10) {
    return `91${digits}`;
  }

  // If starts with 0, remove it and add country code
  if (digits.startsWith("0") && digits.length === 11) {
    return `91${digits.slice(1)}`;
  }

  // Already has country code
  return digits;
}

/**
 * Extract phone number from WhatsApp JID
 * Format: 919876543210@s.whatsapp.net or 919876543210-123456@g.us
 *
 * @param jid - WhatsApp JID
 * @returns Normalized phone number
 */
export function extractPhoneFromJid(jid: string): string {
  // Extract digits before @ or -
  const match = jid.match(/^(\d+)/);
  const rawPhone = match?.[1] ?? jid;
  return normalizePhoneNumber(rawPhone);
}

/**
 * Format phone number for display
 * @param phone - Normalized phone number
 * @returns Formatted string like +91 98765 43210
 */
export function formatPhoneForDisplay(phone: string): string {
  if (!phone || phone.length < 10) {
    return phone;
  }

  // Assume last 10 digits are the actual number
  const countryCode = phone.slice(0, -10) || "91";
  const number = phone.slice(-10);

  return `+${countryCode} ${number.slice(0, 5)} ${number.slice(5)}`;
}

/**
 * Validate phone number format
 * @param phone - Phone number to validate
 * @returns true if valid
 */
export function isValidPhoneNumber(phone: string): boolean {
  const digits = phone.replace(/\D/g, "");
  // Valid if 10-15 digits (international numbers vary)
  return digits.length >= 10 && digits.length <= 15;
}
