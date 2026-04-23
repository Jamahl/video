import "server-only";
import pino from "pino";

const isDev = process.env.NODE_ENV !== "production";

export const log = pino({
  level: process.env.LOG_LEVEL ?? (isDev ? "debug" : "info"),
  base: { service: "videocursor" },
  transport: isDev
    ? { target: "pino-pretty", options: { colorize: true, translateTime: "HH:MM:ss.l" } }
    : undefined,
});

export type RequestLog = ReturnType<typeof pino>;

export function withRequestId(requestId: string) {
  return log.child({ requestId });
}
