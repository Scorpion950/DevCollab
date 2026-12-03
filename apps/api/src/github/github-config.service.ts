import { createPrivateKey, type KeyObject } from "node:crypto";
import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { GitHubAppConfigStatusDto } from "@devcollab/shared";
import {
  isValidStrictGitHubAppSlug,
  normalizePrivateKeyPem,
  parseGitHubAppSlug,
  type AppConfiguration,
} from "../config/environment";

export interface GitHubAppCredentials {
  appId: string;
  appSlug: string;
  privateKey: KeyObject;
  apiBaseUrl: string;
}

@Injectable()
export class GitHubConfigService {
  constructor(private readonly config?: ConfigService<AppConfiguration, true>) {}

  private readRaw() {
    const cfg = this.config?.get("github", { infer: true });
    const rawSlugInput = cfg?.appSlug ?? process.env.GITHUB_APP_SLUG;
    const parsedSlug = parseGitHubAppSlug(rawSlugInput);
    return {
      appId: cfg?.appId ?? process.env.GITHUB_APP_ID?.trim() ?? undefined,
      appSlug: parsedSlug.slug,
      appSlugError: parsedSlug.error,
      privateKeyPem:
        cfg?.privateKey ?? normalizePrivateKeyPem(process.env.GITHUB_APP_PRIVATE_KEY),
      webhookSecret:
        cfg?.webhookSecret ?? (process.env.GITHUB_WEBHOOK_SECRET?.trim() || undefined),
      apiBaseUrl:
        cfg?.apiBaseUrl ??
        (process.env.GITHUB_API_BASE_URL?.trim().replace(/\/$/, "") || "https://api.github.com"),
    };
  }

  private parsePrivateKey(pem: string | undefined): KeyObject | null {
    if (!pem) return null;
    try {
      return createPrivateKey(pem);
    } catch {
      return null;
    }
  }

  getStatus(): GitHubAppConfigStatusDto {
    const raw = this.readRaw();
    const missingFields: string[] = [];
    if (!raw.appId || !/^\d+$/.test(raw.appId)) missingFields.push("GITHUB_APP_ID");
    if (raw.appSlugError) {
      missingFields.push(`GITHUB_APP_SLUG (${raw.appSlugError})`);
    } else if (!raw.appSlug || !isValidStrictGitHubAppSlug(raw.appSlug)) {
      missingFields.push("GITHUB_APP_SLUG");
    }
    if (!raw.privateKeyPem) {
      missingFields.push("GITHUB_APP_PRIVATE_KEY");
    } else if (!this.parsePrivateKey(raw.privateKeyPem)) {
      missingFields.push("GITHUB_APP_PRIVATE_KEY (invalid PEM format)");
    }

    return {
      configured: missingFields.length === 0,
      appSlug: raw.appSlugError ? null : (raw.appSlug ?? null),
      missingFields,
    };
  }

  requireAppCredentials(): GitHubAppCredentials {
    const raw = this.readRaw();
    const status = this.getStatus();
    if (!status.configured || !raw.appId || !raw.appSlug || !isValidStrictGitHubAppSlug(raw.appSlug)) {
      throw new ServiceUnavailableException(
        `GitHub App is not configured cleanly on this server (${status.missingFields.join(", ")}).`,
      );
    }
    const privateKey = this.parsePrivateKey(raw.privateKeyPem);
    if (!privateKey) {
      throw new ServiceUnavailableException("GITHUB_APP_PRIVATE_KEY could not be parsed.");
    }
    return {
      appId: raw.appId,
      appSlug: raw.appSlug,
      privateKey,
      apiBaseUrl: raw.apiBaseUrl,
    };
  }

  getWebhookSecret(): string | null {
    return this.readRaw().webhookSecret ?? null;
  }

  requireUserAuthorizationConfig() {
    const clientId = process.env.GITHUB_APP_CLIENT_ID?.trim();
    const clientSecret = process.env.GITHUB_APP_CLIENT_SECRET?.trim();
    const callbackUrl = process.env.GITHUB_APP_CALLBACK_URL?.trim();
    const encryptionKey = process.env.GITHUB_TOKEN_ENCRYPTION_KEY?.trim();
    if (!clientId || !clientSecret || !callbackUrl || !encryptionKey || !/^[a-f0-9]{64}$/i.test(encryptionKey)) {
      throw new ServiceUnavailableException("GitHub repository authorization is not configured. Contact your platform administrator.");
    }
    let url: URL;
    try { url = new URL(callbackUrl); } catch { throw new ServiceUnavailableException("Invalid GitHub callback configuration."); }
    if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== "https:" && !(process.env.NODE_ENV !== "production" && url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))) {
      throw new ServiceUnavailableException("GitHub callback must use a reachable HTTPS URL in production.");
    }
    return { clientId, clientSecret, callbackUrl: url.toString(), encryptionKey: Buffer.from(encryptionKey, "hex") };
  }

  getApiBaseUrl(): string {
    return this.readRaw().apiBaseUrl;
  }
}
