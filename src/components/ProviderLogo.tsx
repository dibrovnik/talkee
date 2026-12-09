import Anthropic from "@lobehub/icons/es/Anthropic";
import AssemblyAI from "@lobehub/icons/es/AssemblyAI";
import Cohere from "@lobehub/icons/es/Cohere";
import DeepSeek from "@lobehub/icons/es/DeepSeek";
import ElevenLabs from "@lobehub/icons/es/ElevenLabs";
import Fireworks from "@lobehub/icons/es/Fireworks";
import Google from "@lobehub/icons/es/Google";
import Groq from "@lobehub/icons/es/Groq";
import HuggingFace from "@lobehub/icons/es/HuggingFace";
import IBM from "@lobehub/icons/es/IBM";
import Meta from "@lobehub/icons/es/Meta";
import Microsoft from "@lobehub/icons/es/Microsoft";
import Mistral from "@lobehub/icons/es/Mistral";
import Nvidia from "@lobehub/icons/es/Nvidia";
import OpenAI from "@lobehub/icons/es/OpenAI";
import Qwen from "@lobehub/icons/es/Qwen";
import Replicate from "@lobehub/icons/es/Replicate";
import Together from "@lobehub/icons/es/Together";
import Volcengine from "@lobehub/icons/es/Volcengine";
import XAI from "@lobehub/icons/es/XAI";
import type { ComponentType, ReactElement } from "react";
import { siDeepgram } from "simple-icons";

interface LogoProps {
  size?: number;
  className?: string;
  "aria-hidden"?: boolean;
}

type LogoComponent = ComponentType<LogoProps>;

function DeepgramLogo({ size = 18, className }: LogoProps): ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <title>Deepgram</title>
      <path d={siDeepgram.path} />
    </svg>
  );
}

/**
 * Brand marks used by the model rows. The registry is keyed by strings so a
 * newly added adapter/model resolves a logo from its id, engine or name without
 * touching the row component. Unknown brands fall back to their initials.
 */
const LOGO_RULES: Array<{ needles: string[]; Logo: LogoComponent }> = [
  { needles: ["openai", "whisper", "gpt-", "gpt4", "gpt-4", "sora"], Logo: OpenAI },
  { needles: ["groq"], Logo: Groq },
  { needles: ["mistral", "voxtral"], Logo: Mistral },
  { needles: ["deepgram", "nova-"], Logo: DeepgramLogo },
  { needles: ["elevenlabs", "eleven labs", "scribe"], Logo: ElevenLabs },
  {
    needles: ["assemblyai", "assembly ai", "universal-3", "u3-rt", "whisper-rt"],
    Logo: AssemblyAI,
  },
  { needles: ["fireworks"], Logo: Fireworks },
  { needles: ["volcengine", "volc"], Logo: Volcengine },
  { needles: ["xai", "x.ai", "grok"], Logo: XAI },
  { needles: ["nvidia", "nemotron", "parakeet"], Logo: Nvidia },
  { needles: ["qwen", "alibaba"], Logo: Qwen },
  { needles: ["microsoft", "phi-"], Logo: Microsoft },
  { needles: ["gemma", "google", "gemini"], Logo: Google },
  { needles: ["granite", "ibm"], Logo: IBM },
  { needles: ["smollm", "huggingface", "hugging face"], Logo: HuggingFace },
  { needles: ["anthropic", "claude"], Logo: Anthropic },
  { needles: ["cohere"], Logo: Cohere },
  { needles: ["deepseek"], Logo: DeepSeek },
  { needles: ["meta", "llama"], Logo: Meta },
  { needles: ["replicate"], Logo: Replicate },
  { needles: ["together"], Logo: Together },
];

function normalize(value: string): string {
  return value
    .toLocaleLowerCase("en-US")
    .replace(/[^a-z0-9.]+/g, " ")
    .trim();
}

/** Resolve the first brand mark matching any of the supplied hints. */
export function resolveProviderLogo(hints: Array<string | null | undefined>): LogoComponent | null {
  // Check one hint at a time: the provider name must win over a model name
  // shared by several providers (for example Groq API running Whisper).
  for (const hint of hints) {
    const haystack = normalize(hint ?? "");
    if (!haystack) continue;

    for (const rule of LOGO_RULES) {
      if (rule.needles.some((needle) => haystack.includes(needle))) {
        return rule.Logo;
      }
    }
  }

  return null;
}

export function ProviderLogo({
  hints,
  initials,
  size = 18,
}: {
  hints: Array<string | null | undefined>;
  initials: string;
  size?: number;
}): ReactElement {
  const Logo = resolveProviderLogo(hints);
  if (!Logo) {
    return <span className="models-row__logo-text">{initials}</span>;
  }

  return <Logo size={size} aria-hidden={true} />;
}
