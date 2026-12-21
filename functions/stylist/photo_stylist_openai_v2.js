"use strict";

const PHOTO_MODEL_V2 = "gpt-6-luna";

async function completePhotoStylistOpenAiV2({messages, uid, apiKey, meteredFetch}) {
  if (!apiKey) throw new Error("stylist_photo_key_missing");
  const response = await meteredFetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {"Content-Type": "application/json", Authorization: `Bearer ${apiKey}`},
    body: JSON.stringify({
      model: PHOTO_MODEL_V2,
      messages,
      reasoning_effort: "none",
      max_completion_tokens: 540,
      response_format: {type: "json_object"},
    }),
    signal: AbortSignal.timeout(35_000),
  }, {uid, feature: "stylist_photo_discussion_v2", model: PHOTO_MODEL_V2});
  if (!response.ok) throw new Error(`stylist_photo_provider_${response.status}`);
  const data = await response.json();
  const choice = data?.choices?.[0];
  if (choice?.finish_reason !== "stop" || choice.message?.refusal ||
      typeof choice.message?.content !== "string") throw new Error("stylist_photo_response_incomplete");
  const result = JSON.parse(choice.message.content);
  if (!result || typeof result !== "object" || Array.isArray(result) ||
      typeof result.reply !== "string" || !result.reply.trim() ||
      !Array.isArray(result.suggestedItemIds)) throw new Error("stylist_photo_response_invalid");
  return result;
}

module.exports = {completePhotoStylistOpenAiV2};
