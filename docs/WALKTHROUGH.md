# Recorrido de un pedido

Un reporte y una disputa seguidos de punta a punta: wallet → contrato → evento → indexador → base → API → pantalla. Las referencias `archivo:línea` corresponden al commit en que se escribió este documento; si el código cambia, buscar por el nombre de la función.

## 0. Login

1. La web pide un nonce: `apps/api/src/auth/auth.service.ts:28` (`createNonce`). El servidor arma un mensaje Sign-In with Ethereum con el dominio del sitio, la chain y el nonce, y lo guarda en `auth_nonces` con vencimiento de 5 minutos.
2. La wallet firma el mensaje y la web lo manda a `verify` (`auth.service.ts:59`). El servidor recupera la dirección desde la firma del mensaje **guardado**, borra el nonce (si ya no estaba, es un replay y falla) y crea una sesión guardando solo `sha256(token)`.
3. En cada request, `loadSession` (`auth.service.ts:144`) busca la sesión por hash y calcula el rol desde las tablas que llena el indexador: dueño del registry, empresa aprobada o árbitro activo.

## 1. El hunter reporta

1. **Formulario:** `apps/web/src/components/forms.tsx:359` (`CreateReportForm`). Lee los adjuntos en base64 y llama a `POST /reports` (`forms.tsx:398`).
2. **API:** `apps/api/src/reports/reports.controller.ts:17` → `reports.service.ts:73` (`createDraft`):
   - valida textos y adjuntos;
   - comprueba que el bounty exista, que el autor no sea la empresa y que quede escrow libre;
   - calcula el hash del contenido (`reports.service.ts:92`) y el `commitment` (`reports.service.ts:93`, función en `apps/api/src/chain/chain.ts:57`). El commitment mezcla chain, registry, bounty, autor y contenido, así que no se puede reusar para otro autor ni otro bounty;
   - guarda contenido y adjuntos en `report_contents` y `report_files`;
   - devuelve un *intent*: `submitReport(bountyId, commitment)` con el stake como `value`.
3. **Wallet:** `apps/web/src/lib/intents.ts:39` (`sendIntent`) convierte los argumentos según la ABI, manda la transacción y espera el recibo.
4. **Contrato:** `Contracts/contracts/BountyRegistry.sol:199` (`submitReport`):
   - exige el stake exacto, un commitment nuevo y escrow libre;
   - reserva `recompensa + fee` del bounty;
   - emite `ReportSubmitted` (`BountyRegistry.sol:222`) y `EscrowUpdated`.
5. **Indexador:** `apps/api/src/indexer/indexer.service.ts:110` (`catchUp`):
   - pide `getLogs` de las dos direcciones juntas (`indexer.service.ts:120`);
   - decodifica con la ABI de cada contrato (`indexer.service.ts:133`);
   - aplica el tramo en una transacción (`indexer.service.ts:19`, `applyChunk`): inserta el evento en `chain_events` (único por `tx_hash, log_index`), aplica la proyección y mueve el cursor.

   La proyección de `ReportSubmitted` (`apps/api/src/indexer/projector.ts:69`) crea la fila en `reports` con estado `PENDING`.
6. **Vuelta a la pantalla:** `sendIntent` llama a `waitForIndexer` (`intents.ts:28`). Pide `POST /indexer/sync` hasta que el indexador pasa el bloque del recibo. Recién ahí la web recarga "My reports", que sale de `GET /reports/mine`: un `join` entre el contenido off-chain y la fila on-chain por `commitment`.

## 2. La empresa rechaza

1. La empresa ve sus reportes en `forms.tsx:226` (`CompanyBountiesPanel`), que lee `GET /bounties/mine` (`apps/api/src/bounties/bounties.service.ts:120`).
2. Al rechazar escribe un motivo. `reports.service.ts:174` (`rejectIntent`) verifica que sea la empresa del bounty y que el reporte esté `PENDING`, guarda el motivo con su hash y devuelve `rejectReport(reportId, reasonHash)`.
3. `BountyRegistry.sol:241` marca `REJECTED`, guarda `rejectedAt` de este reporte y emite `ReportRejected` con la fecha límite para disputar.

## 3. El hunter disputa

1. `reports.service.ts:184` (`disputeIntent`): solo el autor, solo si está `REJECTED` y quedan rondas. Guarda el argumento con su hash y devuelve `openDispute(reportId, evidenceHash)` con la fee del bounty como `value`.
2. `BountyRegistry.sol:251` (`openDispute`) marca `DISPUTED`, suma una ronda y llama a `createDispute` del manager que el bounty guardó al crearse.
3. `Contracts/contracts/DisputeManager.sol:163` (`createDispute`):
   - solo acepta llamadas de registries habilitados;
   - calcula cuántos árbitros son elegibles (sin el hunter ni la empresa) y exige al menos `minPanel`;
   - fija el número de secuencia de roles, el quórum y la fecha límite;
   - emite `DisputeCreated`.
4. El indexador guarda la disputa (`projector.ts:126`).

## 4. Los árbitros votan

1. `apps/web/src/components/arbitrator-panel.tsx:38` lista `GET /disputes`. La API devuelve solo las disputas en las que ese árbitro es elegible, con la condición SQL de `apps/api/src/chain/intents.ts:19`, la misma regla que `canVote` del contrato (`DisputeManager.sol:155`).
2. `apps/api/src/disputes/disputes.service.ts:65` (`voteIntent`) verifica elegibilidad, que no haya votado y que la votación siga abierta.
3. `DisputeManager.sol:206` (`vote`) registra el voto y emite `VoteCast`.
4. Cuando un lado llega al quórum, o vence el plazo, cualquiera llama a `resolve` (`DisputeManager.sol:223`):
   - **sin quórum:** NO_QUORUM, y la fee vuelve al hunter;
   - **con quórum:** UPHELD si hay más votos a favor del hunter; si no (empate incluido), DISMISSED.

   Después llama a `rule` del registry.
5. `BountyRegistry.sol:283` (`rule`) no hace llamadas externas:
   - **UPHELD:** acredita recompensa + stake + fee al hunter;
   - **DISMISSED:** el stake va a la tesorería;
   - **NO_QUORUM:** reabre la ventana, o en la segunda ronda devuelve el stake.

   El indexador aplica `Ruled` (`projector.ts:91`).

## 5. Cobrar

- Cada árbitro que votó llama a `claimFee` (`DisputeManager.sol:245`) y recibe su parte de la fee en `credits`.
- Hunter, empresa y árbitros ven su saldo en `apps/web/src/components/ui.tsx:71` (`CreditsPanel`) y lo retiran con `withdraw` (`BountyRegistry.sol:321` o el del manager). Es la única función que envía ETH, y está protegida contra reentrancia.

## Quién puede leer qué

`reports.service.ts:219` (`assertCanView`):
- el autor siempre;
- la empresa del bounty, cuando el reporte está on-chain;
- un árbitro, solo si es elegible para una disputa de ese reporte.

El dueño de la plataforma no lee el contenido.
