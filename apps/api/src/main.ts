import "reflect-metadata";

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { NestFactory } from "@nestjs/core";
import { json, urlencoded } from "express";
import type { NextFunction, Request, Response } from "express";

import { MAX_ATTACHMENTS_PER_REPORT, MAX_ATTACHMENT_BYTES } from "@bugbounty/shared";

import { AppModule } from "./app.module.js";

function loadEnvFile() {
  const searchRoots = [
    process.cwd(),
    dirname(new URL(import.meta.url).pathname),
  ];

  for (const root of searchRoots) {
    let current = root;
    for (let index = 0; index < 6; index += 1) {
      const envPath = join(current, ".env");
      if (existsSync(envPath)) {
        const content = readFileSync(envPath, "utf8");
        for (const rawLine of content.split("\n")) {
          const line = rawLine.trim();
          if (!line || line.startsWith("#")) {
            continue;
          }

          const separatorIndex = line.indexOf("=");
          if (separatorIndex === -1) {
            continue;
          }

          const key = line.slice(0, separatorIndex).trim();
          const value = line.slice(separatorIndex + 1).trim();
          if (!(key in process.env)) {
            process.env[key] = value;
          }
        }
        return;
      }

      const parent = join(current, "..");
      if (parent === current) {
        break;
      }
      current = parent;
    }
  }
}

loadEnvFile();

function bodyLimitBytes() {
  const base64 = Math.ceil((MAX_ATTACHMENT_BYTES * MAX_ATTACHMENTS_PER_REPORT * 4) / 3);
  return base64 + 1024 * 1024;
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  const limit = bodyLimitBytes();
  app.use(json({ limit }));
  app.use(urlencoded({ extended: true, limit }));
  app.use((req: Request, res: Response, next: NextFunction) => {
    const started = Date.now();
    res.on("finish", () => {
      console.log(`${req.method} ${req.path} ${res.statusCode} ${Date.now() - started}ms`);
    });
    next();
  });
  const allowedOrigins = [process.env.APP_URL, process.env.ADMIN_APP_URL].filter((value): value is string => Boolean(value));
  console.log("CORS allowed origins:", allowedOrigins);
  app.enableCors({
    origin: allowedOrigins,
    methods: ["GET", "HEAD", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  });
  await app.listen(Number(process.env.API_PORT ?? 4000));
}

void bootstrap();
