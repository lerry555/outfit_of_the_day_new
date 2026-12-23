"use strict";

// A narrow Responses API stream decoder. Only the single structured answer
// text is inspected; reasoning, tool-call data, and refusal text never surface.
const MAX_WIRE_CHARS = 32_000;

function partialAdviceTextV2(raw) {
  // Required schema order, fail closed for defer, late outcome, duplicate keys,
  // or non-JSON material. Decode only complete JSON string escapes.
  const head = /^\s*\{\s*"outcome"\s*:\s*"answer"\s*,\s*"assistantText"\s*:\s*"/u.exec(raw);
  if (!head) return null;
  const source = raw.slice(head[0].length);
  let length = 0;
  for (; length < source.length; length++) {
    const ch = source[length];
    if (ch === '"') break;
    if (ch.charCodeAt(0) < 32) return null;
    if (ch === '\\') {
      if (length + 1 >= source.length) break;
      const escaped = source[length + 1];
      if (escaped === 'u') {
        if (length + 5 >= source.length) break;
        if (!/^[0-9a-f]{4}$/iu.test(source.slice(length+2,length+6))) return null;
        length += 5;
      } else {
        if (!/["\\/bfnrt]/u.test(escaped)) return null;
        length++;
      }
    }
  }
  try {return JSON.parse('"' + source.slice(0,length) + '"');} catch (_) {return null;}
}

// Publish only complete, bounded sentences with no markup, URLs, internal
// fields, real-time/safety or personal-wardrobe claims. This is additive to
// the existing ordinary-advice routing and provider refusal safeguards.
function safeAdviceSentenceV2(sentence) {
  if (typeof sentence !== 'string' || sentence.length < 20 || sentence.length > 240 ||
      !/^[\p{Lu}\p{Lt}]/u.test(sentence) || !/[.!?]$/u.test(sentence) ||
      /[\r\n\t;{}<>`/*\\]/u.test(sentence) || /[\x00-\x1f\ud800-\udfff]/u.test(sentence)) return false;
  const normal=sentence.normalize('NFD').replace(/[\u0300-\u036f]/gu,'').toLowerCase();
  return !/\b(?:http\w*|www|system|prompt|api|pocasi\w*|teplot\w*|dazd\w*|sneh\w*|mraz\w*|nebezpec\w*|bezpec\w*|satnik\w*|kup\w*|obchod\w*|eur|dolar\w*|gps|vlastnis|tvoj\w*)\b/u.test(normal) &&
    /\b(?:farb\w*|modr\w*|biel\w*|cier\w*|siv\w*|hned\w*|bezov\w*|zelen\w*|cerven\w*|bordov\w*|ruzov\w*|fialov\w*|kosel\w*|trick\w*|nohavic\w*|rifl\w*|sak\w*|bund\w*|obuv\w*|tenisk\w*|topank\w*|mikin\w*|svetr\w*|strih\w*|vzor\w*|material\w*|elegant\w*|formal\w*|kombin\w*|styl\w*|dopln\w*|outfit\w*)\b/u.test(normal);
}

function completeAdvicePrefixV2(raw, previous='') {
  const decoded=partialAdviceTextV2(raw);
  if (typeof decoded !== 'string' || decoded.length > 900) return null;
  const text=decoded.trimStart().replace(/\s+/gu,' ');
  if (previous && !text.startsWith(previous+' ')) return null;
  const rest=previous?text.slice(previous.length+1):text;
  // A sentence boundary is only confirmed by following whitespace; never
  // claim an abbreviation or an incomplete decimal at the current chunk end.
  const boundary=rest.search(/[.!?] /u);
  if(boundary<0)return null;
  const sentence=rest.slice(0,boundary+1);
  if(!safeAdviceSentenceV2(sentence))return null;
  const result=previous?previous+' '+sentence:sentence;
  return result.length<=600?result:null;
}

async function consumePlainAdviceSseV2(response,{publish, signal}={}) {
  if (!response?.body || typeof response.body[Symbol.asyncIterator] !== 'function') throw new Error('advice_stream_body_missing');
  const decoder = new TextDecoder('utf-8',{fatal:true});
  let buffer='',raw='',published='',completed=null,outputDone=null,outputKey=null,disabled=false;
  async function frame(frameText) {
    const payload=frameText.split(/\r?\n/u).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n');
    if(!payload||payload==='[DONE]')return;
    const event=JSON.parse(payload);
    if(completed)throw new Error('advice_stream_after_terminal');
    switch(event.type){
    case 'response.output_text.delta': {
      const key=[event.item_id,event.output_index,event.content_index].join(':');
      if(outputDone!==null||outputKey!==null&&key!==outputKey||typeof event.delta!=='string')throw new Error('advice_stream_multiple_outputs');
      outputKey=key;raw+=event.delta;
      if(raw.length>MAX_WIRE_CHARS)throw new Error('advice_stream_too_long');
      if(!disabled&&publish){
        // The provider may deliver several sentences in a single delta.
        // Publish its largest safe prefix once rather than serially writing
        // artificial intermediate states and delaying the final answer.
        let prefix, latest=published;
        while((prefix=completeAdvicePrefixV2(raw,latest))) latest=prefix;
        if(latest!==published){
          signal?.throwIfAborted();
          if(await publish(latest)!==true)disabled=true;
          else published=latest;
        }
      }
      break;
    }
    case 'response.output_text.done':
      if(typeof event.text!=='string'||event.text!==raw||outputDone!==null)throw new Error('advice_stream_text_mismatch');
      outputDone=event.text;break;
    case 'response.completed':
      completed=event.response;
      if(!completed||completed.status!=='completed'||outputDone!==raw)throw new Error('advice_stream_incomplete');
      break;
    case 'response.failed': case 'response.incomplete': case 'error':
    case 'response.refusal.delta': case 'response.refusal.done':
      throw Object.assign(new Error('advice_stream_interrupted'),{response:event.response,code:event.type.includes('refusal')?'stylist_provider_refused':'advice_stream_interrupted'});
    default: break; // all reasoning and lifecycle deltas are discarded
    }
  }
  try {
    for await(const chunk of response.body){
      signal?.throwIfAborted();
      buffer+=typeof chunk==='string'?chunk:decoder.decode(chunk,{stream:true});
      if(buffer.length>MAX_WIRE_CHARS)throw new Error('advice_stream_frame_too_long');
      let idx;
      while((idx=buffer.search(/\r?\n\r?\n/u))>=0){
        const sep=buffer.slice(idx).match(/^\r?\n\r?\n/u)[0];
        const part=buffer.slice(0,idx);buffer=buffer.slice(idx+sep.length);await frame(part);
      }
    }
    buffer+=decoder.decode();
    if(buffer.trim())await frame(buffer);
    if(!completed)throw new Error('advice_stream_missing_terminal');
    const final=JSON.parse(raw);
    if(published && (final.outcome!=='answer'||typeof final.assistantText!=='string'||!final.assistantText.trim().replace(/\s+/gu,' ').startsWith(published)))throw new Error('advice_stream_final_mismatch');
    return {response:completed,published,raw};
  }catch(error){error.published=published;error.response=error.response||completed;throw error;}
}

module.exports={partialAdviceTextV2,safeAdviceSentenceV2,completeAdvicePrefixV2,consumePlainAdviceSseV2};
