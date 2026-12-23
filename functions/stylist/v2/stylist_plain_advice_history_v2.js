"use strict";
// Only server-committed ordinary advice may seed native-stream followups.
// Keep prior user prompts bounded; assistant text is recovered from the exact
// canonical turn replay, not accepted from a client-supplied chat history.
const MAX_PLAIN_ADVICE_HISTORY = 3;
function safeAdviceHistoryTextV2(value) {
  if(typeof value!=="string"||!value.trim()||value.length>900||/[{}<>`\\]/u.test(value))return false;
  const normal=value.normalize("NFD").replace(/[\u0300-\u036f]/gu,"").toLowerCase();
  return !/\b(?:http\w*|www|system\w*|prompt\w*|instrukci\w*|ignoruj\w*|api|pocasi\w*|teplot\w*|dazd\w*|sneh\w*|mraz\w*|nebezpec\w*|bezpec\w*|satnik\w*|kup\w*|obchod\w*|eur|dolar\w*|gps)\b/u.test(normal);
}
function trustedPlainAdviceHistoryV2(state) {
  const chain=state?.conversationMemory?.plainAdviceHistoryV2;
  if (!Array.isArray(chain)||!chain.length||chain.length>MAX_PLAIN_ADVICE_HISTORY ||
      state?.currentOutfit?.itemIds?.length || state?.conversationMemory?.pendingQuestion ||
      state?.conversationMemory?.pendingAction || state?.conversationMemory?.referenceWardrobeIds?.length ||
      state?.context?.groundingRequirements?.weatherRequired || state?.scenarioMemory?.activeScenarioId) return null;
  if (chain.at(-1)?.revision !== state.revision) return null;
  const history=[];
  for(let i=0;i<chain.length;i++) {
    const entry=chain[i];
    if (!entry || !Number.isInteger(entry.revision)||entry.revision<1||typeof entry.turnId!=='string'||
      typeof entry.userText!=='string'||!entry.userText.trim()||entry.userText.length>240 ||
      (i>0 && entry.revision!==chain[i-1].revision+1)) return null;
    const replay=state.replay?.turns?.find(row=>row.turnId===entry.turnId)?.result;
    if(replay?.action!=='chat'||replay.resultingSessionRevision!==entry.revision||
       replay.display?.itemIds?.length||replay.resultingOutfit?.itemIds?.length||replay.quickReplies?.length||
       !safeAdviceHistoryTextV2(replay.assistantText))return null;
    history.push({role:'user',content:entry.userText},{role:'assistant',content:replay.assistantText});
  }
  return history;
}
function appendPlainAdviceHistoryV2(nextState, {priorState,turnId,userText}) {
  const previous=trustedPlainAdviceHistoryV2(priorState) ? priorState.conversationMemory.plainAdviceHistoryV2 : [];
  return {...nextState,conversationMemory:{...nextState.conversationMemory,
    plainAdviceHistoryV2:[...previous,{turnId,revision:nextState.revision,userText}].slice(-MAX_PLAIN_ADVICE_HISTORY)}};
}
module.exports={MAX_PLAIN_ADVICE_HISTORY,safeAdviceHistoryTextV2,trustedPlainAdviceHistoryV2,appendPlainAdviceHistoryV2};
