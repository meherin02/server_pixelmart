import type { ErrorRequestHandler, RequestHandler } from "express";

export const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json({ message: `API route not found: ${req.method} ${req.path}`, code: "NOT_FOUND" });
};

export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ message: "An unexpected server error occurred.", code: "INTERNAL_ERROR" });
};

