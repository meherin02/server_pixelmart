import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Request, RequestHandler } from "express";
import { env } from "../config/env.js";
import { getDatabase } from "../config/database.js";

export type UserRole = "buyer" | "seller" | "admin";
export interface AuthenticatedUser {
  id: string;
  email: string;
  role: UserRole;
  accountStatus: "active" | "blocked";
}
export interface AuthenticatedRequest extends Request { user?: AuthenticatedUser }

const jwks = createRemoteJWKSet(new URL(env.BETTER_AUTH_JWKS_URL));

export const verifyToken: RequestHandler = async (req, res, next) => {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    res.status(401).json({ message: "A valid access token is required.", code: "AUTH_REQUIRED" });
    return;
  }
  try {
    const { payload } = await jwtVerify(header.slice(7).trim(), jwks, {
      issuer: env.BETTER_AUTH_URL,
      audience: env.BETTER_AUTH_URL,
    });
    const id = payload.sub;
    if (!id) {
      res.status(401).json({ message: "The token identity is invalid.", code: "INVALID_IDENTITY" });
      return;
    }

    // Query by Better Auth's canonical string ID, then use current database role/status.
    const user = await getDatabase().collection("user").findOne({ _id: id }, {
      projection: { email: 1, role: 1, accountStatus: 1 },
    });
    if (!user) {
      res.status(401).json({ message: "The account for this session no longer exists.", code: "ACCOUNT_NOT_FOUND" });
      return;
    }
    if (user.accountStatus === "blocked") {
      res.status(403).json({ message: "This account is blocked.", code: "ACCOUNT_BLOCKED" });
      return;
    }
    if (!["buyer", "seller", "admin"].includes(user.role)) {
      res.status(403).json({ message: "The account role is not permitted.", code: "INVALID_ROLE" });
      return;
    }

    (req as AuthenticatedRequest).user = {
      id,
      email: user.email,
      role: user.role as UserRole,
      accountStatus: user.accountStatus ?? "active",
    };
    next();
  } catch (error) {
    const expired = error instanceof Error && error.name === "JWTExpired";
    res.status(401).json({
      message: expired ? "Your session has expired. Please sign in again." : "The access token is invalid.",
      code: expired ? "TOKEN_EXPIRED" : "INVALID_TOKEN",
    });
  }
};

function allowRoles(...roles: UserRole[]): RequestHandler {
  return (req, res, next) => {
    const user = (req as AuthenticatedRequest).user;
    if (!user) {
      res.status(401).json({ message: "Authentication is required.", code: "AUTH_REQUIRED" });
      return;
    }
    if (!roles.includes(user.role)) {
      res.status(403).json({ message: "Your role cannot access this resource.", code: "FORBIDDEN" });
      return;
    }
    next();
  };
}

export const verifyAdmin = allowRoles("admin");
export const verifySeller = allowRoles("seller");
export const verifyBuyer = allowRoles("buyer");
export const verifyBuyerOrSeller = allowRoles("buyer", "seller");

