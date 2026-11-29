// Config: centralises runtime settings read from environment variables.

export const config = {
  port: Number(process.env.PORT) || 8000,
  anthropicApiKey: process.env.ANTHROPIC_API_KEY || "",
};
