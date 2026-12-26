import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Request, RequestHandler } from "express";
import { env } from "../config/env.js";
import { getDatabase } from "../config/database.js";
import { COLLECTIONS, type AccountStatus, type UserRole } from "../config/collections.js";
import { userDocFilter } from "../utils/format.js";

export type { UserRole, AccountStatus };
export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  accountStatus: AccountStatus;
}
export interface AuthenticatedRequest extends Request { user?: AuthenticatedUser }

const jwks = createRemoteJWKSet(new URL(env.BETTER_AUTH_JWKS_URL));

/**
 * Verifies the JWT issued by Better Auth's `jwt` plugin using its JWKS endpoint.
 * Issuer, audience, and expiry are enforced; the user's role and account status
 * are always read fresh from MongoDB so stale tokens cannot keep privileges
 * after a role change or block.
 */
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
    if (!id || typeof id !== "string") {
      res.status(401).json({ message: "The token identity is invalid.", code: "INVALID_IDENTITY" });
      return;
    }

    const user = await getDatabase().collection<{ _id: unknown; email: string; name?: string; role?: string; accountStatus?: string }>(COLLECTIONS.USERS).findOne(userDocFilter(id), {
      projection: { email: 1, name: 1, role: 1, accountStatus: 1 },
    });
    if (!user) {
      res.status(401).json({ message: "The account for this session no longer exists.", code: "ACCOUNT_NOT_FOUND" });
      return;
    }
    if ((user.accountStatus as AccountStatus | undefined) === "blocked") {
      res.status(403).json({ message: "This account is blocked. Contact support for assistance.", code: "ACCOUNT_BLOCKED" });
      return;
    }
    if (!["buyer", "seller", "admin"].includes(String(user.role))) {
      res.status(403).json({ message: "The account role is not permitted.", code: "INVALID_ROLE" });
      return;
    }

    (req as AuthenticatedRequest).user = {
      id,
      email: String(user.email),
      name: String(user.name ?? "PixelMart member"),
      role: user.role as UserRole,
      accountStatus: (user.accountStatus as AccountStatus | undefined) ?? "active",
    };
    next();
  } catch (error) {
    const expired = error instanceof Error && (error.name === "JWTExpired" || error.message.includes("exp"));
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
export const verifyAuthenticatedUser = (req: Request) => (req as AuthenticatedRequest).user!;
