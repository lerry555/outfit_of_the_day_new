# Optional visual description for Home

New photo analyses can include `visualStylingDescriptionV1` in the same
Gemini 3.5 Flash V2 response that populates the Add Clothing form. The prompt
asks for directly visible, useful details in natural Slovak, such as the scale
and position of a print, accent placement, silhouette and surface appearance.
There is no sentence-count limit. Ambiguous details are omitted; background,
people, private text, brand, fiber, warmth and weather protection are not
inferred in this description. A missing, malformed or oversized description
does not fail analysis or prevent the item from being saved.

The phone stores the optional string in the wardrobe item when the user saves
the Add Clothing form; edits retain it and there is no bulk re-analysis of old
items. It is separate from the user's editable fields. The Home GPT-6 Luna
composer receives it alongside the owner's structured wardrobe item when
present, with instructions to use it for styling but prioritize the confirmed
structured type, palette and brand, and leave the weather checks in place.
Descriptive text is untrusted data and is not proof of clothing performance.

Roll out independently from the basic Home feature. This change requires an
updated `analyzeClothingImage` and `composeHomeOutfitsV1` in us-east1 and an
updated Flutter build for persistence. Do not update the Stylist service or
migrate Firestore. Test one upload in the full app and inspect the saved
description, then verify the Home path selects only real wardrobe item IDs.
No extra model request is added; the extra tokens are metered on the existing
Gemini response and Home request.
