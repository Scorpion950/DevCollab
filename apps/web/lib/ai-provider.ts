export function formatAiProviderLabel(
  provider: string | null | undefined,
  model?: string | null,
  apiBaseUrl?: string | null,
): string {
  const p = (provider ?? "").trim().toLowerCase();
  const m = (model ?? "").trim().toLowerCase();
  const base = (apiBaseUrl ?? "").trim().toLowerCase();
  if (
    p === "nvidia" ||
    p === "nvidia-nim" ||
    base.includes("integrate.api.nvidia.com") ||
    (p === "openai-compatible" && m.startsWith("nvidia/"))
  ) {
    return "NVIDIA NIM";
  }
  if (p === "openai") return "OpenAI";
  if (p === "anthropic") return "Anthropic";
  if (p === "openai-compatible") return "OpenAI-Compatible";
  return provider?.trim() || "Unconfigured";
}
