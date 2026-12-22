import { MongoClient, type Db } from "mongodb";
import { env } from "./env.js";

let client: MongoClient | undefined;
let database: Db | undefined;

export async function connectDatabase(): Promise<Db> {
  if (database) return database;
  client = new MongoClient(env.MONGODB_URI);
  await client.connect();
  database = client.db(env.MONGODB_DATABASE);
  return database;
}

export function getDatabase(): Db {
  if (!database) throw new Error("Database is not connected yet.");
  return database;
}

export async function closeDatabase(): Promise<void> {
  await client?.close();
  client = undefined;
  database = undefined;
}

