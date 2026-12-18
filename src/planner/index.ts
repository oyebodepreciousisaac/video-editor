import { planWithGemini } from './gemini-planner.js';
import { planLocally } from './local-planner.js';
import type { PlannerContext, PromptPlanResult } from './schema.js';

export {
  type PlannerContext,
  type PlannerSource,
  type PromptPlanRequest,
  PromptPlanRequestSchema,
  type PromptPlanResult,
} from './schema.js';

/**
 * Translate a natural-language editing prompt into validated timeline verbs.
 * Uses Gemini when GEMINI_API_KEY is set, falling back cleanly to the local
 * deterministic planner when no key is configured or if the API request fails.
 */
export async function planPrompt(
  prompt: string,
  ctx: PlannerContext,
): Promise<PromptPlanResult> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (apiKey) {
    let reason = 'Gemini API request failed.';
    try {
      const attempt = await planWithGemini(prompt, ctx, apiKey);
      if (attempt.ok) {
        return attempt.plan;
      }
      reason = attempt.reason;
    } catch (err) {
      reason = err instanceof Error ? err.message : String(err);
    }
    const fallback = planLocally(prompt, ctx);
    return {
      ...fallback,
      warnings: [
        `${reason} Used the local planner instead.`,
        ...fallback.warnings,
      ],
    };
  }

  return planLocally(prompt, ctx);
}
