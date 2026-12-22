import { runAgent, ChatCompletionsCompatibleProvider } from '@future-agi/omega-core';
import { admit } from './policy.mjs';

export async function runTriage(unit, { apiKey, baseURL, model } = {}) {
  const key = apiKey || process.env.GEMINI_API_KEY;
  const base = baseURL || process.env.NS_TRIAGE_BASE || 'https://api.openai.com/v1';
  const mod = model || process.env.NS_TRIAGE_MODEL || 'gpt-4o';

  if (!key) {
    return {
      decision: 'ESCALATE',
      reason: 'No API key provided',
      questions: []
    };
  }

  try {
    const provider = new ChatCompletionsCompatibleProvider({
      apiKey: key,
      baseURL: base,
      model: mod
    });

    const agentResponse = await runAgent(provider, {
      messages: [
        {
          role: 'system',
          content: 'You are a security triage agent for Terraform checks. Return valid JSON with keys: decision (AUTOFIX, PROPOSE, ESCALATE, REFUSE), reason, questions (array of strings).'
        },
        {
          role: 'user',
          content: `Triage this finding:\nCheck: ${unit.check}\nResource: ${unit.resource}\nFile: ${unit.file}\nCode:\n${unit.code || ''}`
        }
      ]
    });

    let text = '';
    if (typeof agentResponse === 'string') {
      text = agentResponse;
    } else if (agentResponse && typeof agentResponse.content === 'string') {
      text = agentResponse.content;
    } else {
      text = JSON.stringify(agentResponse);
    }

    let parsed;
    try {
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      parsed = JSON.parse(jsonMatch ? jsonMatch[0] : text);
    } catch (e) {
      return {
        decision: 'ESCALATE',
        reason: 'Failed to parse LLM JSON response: ' + e.message,
        questions: []
      };
    }

    const proposed = parsed.decision || 'ESCALATE';
    const admission = admit(unit.check, proposed);

    return {
      decision: admission.final,
      reason: parsed.reason || 'Triage completed',
      questions: parsed.questions || [],
      admission
    };
  } catch (err) {
    return {
      decision: 'ESCALATE',
      reason: 'Error running agent: ' + err.message,
      questions: []
    };
  }
}
