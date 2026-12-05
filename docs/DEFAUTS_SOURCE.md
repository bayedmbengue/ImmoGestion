# Défauts hérités de l'application d'origine (non corrigés)

## Valeurs de gabarits HTML perdues

Dans votre `app.js` (présent dès le premier commit Git), des expressions `${…}` ont été remplacées par un simple antislash : à l'écran ces champs s'affichent **vides** (ex. `<td>\</td>`). Les valeurs d'origine ne peuvent pas être déduites avec certitude, elles n'ont donc pas été « devinées ». Fonctions concernées (numéros de lignes de `renderer/app.js`) :

* `openDet` — lignes 1295, 1314, 1337
* `printQR` — lignes 1378, 1390, 1391, 1392
* `rdAxes` — lignes 1749
* `loadRevisions` — lignes 2173
* `renderIC` — lignes 2536, 2537, 2538, 2541, 2558, 2559, 2560, 2563, 2573, 2574
* `printInvContra` — lignes 2643, 2644, 2650
* `_printInvHTML` — lignes 3096, 3097
* `affRenderDropdown` — lignes 3389
* `affSelectImmo` — lignes 3434
* `rdEc` — lignes 3945, 3948, 3977
* `genRap` — lignes 4620
* `rdUsers` — lignes 5232
* `buildAmortImmoCard` — lignes 5518, 5519, 5522, 5525

Chaque ligne est à rétablir en comparant avec le gabarit voisin qui, lui, est intact (ex. `${escapeHtml(im.code)}`).
