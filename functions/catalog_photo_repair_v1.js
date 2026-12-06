"use strict";
// A confirmed, material inner-label change to another known brand is a
// repairable identity error. The planner still rejects uncertain or minor
// labels through the evidence/impact gates below.
const REPAIRABLE=new Set(["BRAND","LOGO","TEXT","LABEL","COLOUR","PATTERN","POCKET","ZIP","BUTTON","CUT","SOLE","LACES","PANEL","DISTRESSING","HARDWARE"]);
function clean(s){return String(s||"").replace(/[\r\n\t]/g," ").replace(/[^\p{L}\p{N}\s.,:'"#-]/gu," ").replace(/\s+/g," ").trim().slice(0,180);}
function priorPreservation(priorPlans, currentIssues) {
  const current = new Set(currentIssues.map(issue => `${issue.featureType}|${issue.originalAppearance}`));
  const preserved = [];
  for (const plan of Array.isArray(priorPlans) ? priorPlans : []) {
    for (const issue of Array.isArray(plan?.issues) ? plan.issues : []) {
      const key = `${issue.featureType}|${issue.originalAppearance}`;
      if (!current.has(key) && !preserved.some(entry => entry.featureType === issue.featureType && entry.originalAppearance === issue.originalAppearance)) {
        preserved.push({featureType: issue.featureType, originalAppearance: issue.originalAppearance});
      }
    }
  }
  return preserved.slice(0, 4);
}
function presentationRepair(observation, requirement) {
  // These are machine-readable profile enums, not free prose.  Preserve
  // their spelling (including underscores) so the generation contract can
  // reference the immutable profile exactly.
  const expected = String(requirement?.requestedPresentationType || "").trim().slice(0, 80);
  const observed = String(observation?.catalog?.presentationTypeObserved || "").trim().slice(0, 80);
  // Presentation is repairable only when Carbon reports a concrete mismatch
  // against the immutable profile requirement.  A generic quality failure is
  // deliberately not turned into another paid generation.
  if (!expected || !observed || expected === observed) return null;
  return {expected, observed};
}
function issueTerms(issue) {
  const featureTerms = {
    DISTRESSING:["distress","rip","ripped","tear","torn","hole","patch"],
    HARDWARE:["belt","buckle","rivet","hardware","keeper","fastener"],
    CUT:["silhouette","contour","waist","bust","hip","shoulder","torso","armhole","fit"],
  };
  return [...(featureTerms[issue.featureType] || [String(issue.featureType || "").toLowerCase()]),
    ...(`${issue.originalAppearance || ""} ${issue.candidateAppearance || ""}`.toLowerCase().match(/[a-z]{4,}/g) || [])]
    .filter((value,index,values)=>value && values.indexOf(value)===index);
}
function questionTargetsIssue(question, issue) {
  const text=String(question || "").toLowerCase();
  return issueTerms(issue).some(term=>text.includes(term));
}
function repairPlan(observation,{priorPlans=[],attempt=1,requirement=null}={}){
  if(!observation||!Array.isArray(observation.differences))return null;
  const issues=observation.differences.filter(d=>d&&REPAIRABLE.has(d.featureType)&&d.evidenceStrength==="CONFIRMED"&&["MATERIAL","IDENTITY_BREAKING"].includes(d.practicalImpact)&&clean(d.originalAppearance)&&clean(d.candidateAppearance));
  const presentation=presentationRepair(observation, requirement);
  const normalisedIssues=issues.slice(0,4).map(d=>({featureType:d.featureType,differenceType:d.differenceType,originalAppearance:clean(d.originalAppearance),candidateAppearance:clean(d.candidateAppearance)}));
  if(!normalisedIssues.length&&!presentation)return null;
  // A material question about the *same* feature is fail-closed.  An unrelated
  // uncertainty must not suppress a separately confirmed, repairable identity
  // defect such as a moved defining rip; the next full Carbon validation still
  // evaluates both the repaired feature and the unresolved question.
  const blockingQuestion=(observation.unresolvedQuestions||[]).some(question=>normalisedIssues.some(issue=>questionTargetsIssue(question,issue)));
  if(blockingQuestion)return null;
  return {version:"catalog-repair-v2",attempt,issues:normalisedIssues,presentation,preserve:priorPreservation(priorPlans,normalisedIssues)};
}
function repairPrompt(plan){if(plan?.version==="catalog-source-retry-v1")return ` RETRY ${Number(plan.attempt)||1}: Create a fresh catalogue photo directly from the original user photo. The previous output did not receive a definitive approval. Match all visible garment construction, colours, proportions, logos and details; do not infer, invent or attempt to repair any unconfirmed feature.`;if(!plan||( !plan?.issues?.length&&!plan?.presentation))return "";const preserved=Array.isArray(plan.preserve)&&plan.preserve.length?` These earlier corrections now match the source; preserve them: ${plan.preserve.map(x=>`${x.featureType}: '${x.originalAppearance}'`).join(" | ")}.`:"";const hasMovedDistressing=plan.issues?.some(issue=>issue.featureType==="DISTRESSING"&&issue.differenceType==="MOVED");const hasUnsupportedContour=plan.issues?.some(issue=>issue.featureType==="CUT"&&issue.differenceType==="UNSUPPORTED_BODY_CONTOUR");const issues=plan.issues?.length?` Correct these confirmed mismatches exactly, without copying the rejected candidate: ${plan.issues.map(x=>`${x.featureType} ${x.differenceType}; original: '${x.originalAppearance}'; rejected candidate: '${x.candidateAppearance}'`).join(" | ")}.`:"";const orientation=hasMovedDistressing?" For a moved rip or hole, match its side and position directly to the original photo in viewer-facing image coordinates. Do not infer garment/wearer left or right from prose alone; the original image is authoritative.":"";const contour=hasUnsupportedContour?" Restore the source-supported outer silhouette exactly: preserve shoulder and torso width, armhole shape, waist and hip line, and straight, relaxed, or fitted construction. Remove only the unsupported anatomical contour; do not alter logo, colour, material, seams, or other source-supported details.":"";const presentation=plan.presentation?` Render the required ${plan.presentation.expected} presentation instead of ${plan.presentation.observed}; do not alter product identity to achieve the presentation.`:"";return ` REPAIR ATTEMPT ${Number(plan.attempt)||1}: The prior candidate was rejected. Use the original user photo as the sole identity authority.${issues}${orientation}${contour}${presentation}${preserved} Re-evaluate the complete product and preserve every source-supported logo, readable text, colour, silhouette and defining feature.`;}
function nextCatalogRepair(queue, validation, repairsAllowed) {
  const repairsUsed=Math.max(0,Number(queue.generationCalls||0)-1);
  if(queue.repairEnabled!==true || repairsUsed>=repairsAllowed) return null;
  const outcome=validation?.validationOutcome||validation;
  const direct=queue.inputContract==="confirmed-catalog-v2";
  const review=outcome?.overallVerdict==="REVIEW" || outcome?.practicalRecognizabilityVerdict==="REVIEW";
  const concrete=review?null:repairPlan(validation?.validationObservation,
    {priorPlans:queue.repairHistory||[],attempt:repairsUsed+1,requirement:queue.manifestRequirement||null});
  if(concrete)return concrete;
  // Only for confirmed app uploads with an actual, structured non-pass verdict.
  // Transport errors and missing model output do not enter this paid path.
  return direct&&["REVIEW","FAIL"].includes(outcome?.overallVerdict)&&Array.isArray(validation?.validationObservation?.differences)
    ?{version:"catalog-source-retry-v1",attempt:repairsUsed+1,issues:[],presentation:null,preserve:[]}
    :null;
}
module.exports={repairPlan,repairPrompt,nextCatalogRepair};
