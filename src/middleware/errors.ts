import type { ErrorRequestHandler, RequestHandler } from "express";
import { z } from "zod";

export class AppError extends Error {
  constructor(
    public status: number,
    message: string,
    public code = "BAD_REQUEST",
    public details?: unknown,
  ) {
    super(message);
  }
}

export function formatZodError(error: z.ZodError) {
  return z.flattenError(error).fieldErrors;
}

export function assert(condition: unknown, status: number, message: string, code?: string): asserts condition {
  if (!condition) throw new AppError(status, message, code);
}

export const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json({ message: `API route not found: ${req.method} ${req.path}`, code: "NOT_FOUND" });
};

export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof AppError) {
    res.status(error.status).json({ message: error.message, code: error.code, ...(error.details ? { details: error.details } : {}) });
    return;
  }
  console.error("[PixelMart API error]", error);
  res.status(500).json({ message: "An unexpected server error occurred.", code: "INTERNAL_ERROR" });
};

/** Wrap async Express handlers so rejected promises reach the central error handler. */
export function asyncHandler<T extends RequestHandler>(handler: T): T {
  return ((req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  }) as T;
}
