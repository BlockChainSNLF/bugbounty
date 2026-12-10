# Diseño

Este documento explica por qué la plataforma está armada como está. Cada regla de los contratos tiene acá su justificación. La idea es que el equipo lo reescriba con sus palabras antes del final.

## 1. Dos contratos con roles separados

**`BountyRegistry`** guarda todos los bounties como structs dentro de un solo contrato: escrow, reportes, aceptar y rechazar.

**`DisputeManager`** guarda todo lo del arbitraje: árbitros, disputas, votos y fees.

Se hablan por dos interfaces (`contracts/Arbitration.sol`), con el patrón Arbitrable/Arbitrator de ERC-792, el mismo que usa Kleros:
- el registry llama a `createDispute` cuando el hunter disputa un rechazo;
- el manager devuelve el resultado llamando a `rule(disputeId, reportId, ruling)`.

**Por qué así:**
- **Una sola dirección para los bounties.** La v1 deployaba un contrato por bounty desde el navegador. Eso obligaba al backend a seguir N direcciones, y el auto-registro de cada bounty en el contrato de disputas era una puerta abierta (ver sección 5).
- **El arbitraje se puede reemplazar.** Cada bounty guarda qué arbitrator usa en el momento en que se crea. El dueño puede apuntar los bounties nuevos a otro `DisputeManager` sin tocar el escrow de los existentes. Esto responde a "disputas hardcodeadas".
- **No es por eficiencia de gas.** El código que no se llama no cuesta gas. La razón es de diseño: separar la lógica de plata de la de disputas, poder probar cada una por separado con un mock (`MockArbitrator`, `MockArbitrable`) y poder explicarlas por separado.

**Alternativas descartadas:**

| Opción | Por qué no |
|---|---|
| Un contrato por bounty (v1) | N direcciones a indexar; el auto-registro abría el ataque del pool |
| Un solo contrato con todo | Acopla plata y disputas; cambiar el mecanismo de disputas obliga a redeployar el contrato que tiene los fondos |
| Factory + un clon por bounty | Sigue habiendo N direcciones y más código, sin beneficio |

**Regla de seguridad:** `rule()` no hace llamadas externas y no revierte con un input válido. Así, una disputa resuelta siempre impacta en el reporte (test "D9" en `test/Integration.ts`).

## 2. Reglas y parámetros

Los parámetros los fija el dueño dentro de límites, y se copian en cada bounty o disputa en el momento en que se crea. Cambiar un parámetro nunca cambia las reglas de un bounty o una disputa que ya existe.

| Parámetro | Dónde | Por defecto | Límites | Por qué |
|---|---|---|---|---|
| `stakeBps` | Registry, copiado en cada bounty | 200 (2 % de lo que reserva un reporte) | 1 % a 10 % | El spam cuesta plata. El hunter honesto lo recupera si lo aceptan o si no hay decisión. |
| `disputeWindow` | Registry, copiado en cada bounty | 3 días | 60 s a 30 días | Tiempo del hunter para decidir si disputa. Es un mínimo: un rechazo no se puede cerrar mientras no haya panel disponible. |
| `responseWindow` | Lo elige la empresa al crear el bounty | 7 días en la web | 60 s a 30 días | Plazo de la empresa para aceptar o rechazar cada reporte. Si no contesta a tiempo, el hunter puede disputar el reporte pendiente sin esperar un rechazo. |
| `disputeFee` | Manager, copiado en cada bounty | 0,01 ETH | hasta 0,1 ETH | Paga el trabajo de los árbitros. La paga el hunter al disputar; si gana, se la devuelve la empresa. |
| `votingPeriod` | Manager, copiado en cada disputa | 3 días | 60 s a 30 días | Tiempo para leer la evidencia y votar. Si un lado llega al quórum antes, se resuelve antes. |
| `minPanel` | Manager | 3 | 3 a 15 | El panel más chico en el que ningún árbitro decide solo. |
| `quorum` | Calculado | mayoría de los elegibles | | Reemplaza el `>= 2` fijo de la v1. |
| `MAX_ROUNDS` | Constante | 2 | | Si el panel no vota, el hunter tiene un reintento y después recupera todo. Evita un loop infinito. |

### Recompensa por reporte válido

Cada reporte aceptado cobra la recompensa fija del bounty mientras alcance el escrow. No hay un único ganador. Es como funcionan los programas reales (HackerOne, Immunefi), y es lo que permite reservar plata por reporte.

Cada reporte reserva `recompensa + fee de disputa` del escrow cuando se envía. Por eso:
- un pago siempre tiene fondos;
- la empresa puede resolver los reportes en cualquier orden;
- la empresa puede retirar solo lo que no está reservado.

### Plazo de respuesta de la empresa

Cada reporte guarda `responseDeadline = envío + responseWindow`. Antes, una empresa podía dejar un reporte `PENDING` para siempre: el stake del hunter y la reserva quedaban trabados y el hunter no tenía a quién reclamar. Ahora, pasado el plazo, `openDispute` acepta también un reporte `PENDING` y deciden los árbitros (cuenta como una ronda). Mientras el hunter no dispute, la empresa todavía puede aceptar o rechazar tarde. Tests R15 y R16.

### El stake va a la tesorería

Si el rechazo queda firme (por `finalizeRejection` o por un fallo `DISMISSED`), el stake no va a la empresa ni a los árbitros. Si fuera a la empresa, tendría un incentivo para rechazar; si fuera a los árbitros, para votar en contra del hunter. Se suma a `treasury`, y el dueño lo retira con `withdrawTreasury` (test R17).

El dueño no rechaza reportes ni vota, y los árbitros cobran lo mismo gane quien gane. Hoy el dueño da de alta a los árbitros; el plan es reemplazar eso por un pool automático con puntaje, y ahí el dueño deja de tener cualquier influencia sobre el resultado de una disputa.

### Empate

Un empate es `DISMISSED`: el hunter no logró convencer a la mayoría del panel. Esto es explícito en `DisputeManager.resolve` y lo cubre el test D6.

### Quién vota

Vota todo árbitro que estaba activo cuando se abrió la disputa, salvo el hunter y la empresa. No hay sorteo: la v1 sorteaba con `prevrandao`, que se puede manipular.

La elegibilidad se fija con un número de secuencia (`roleSeq`) que sube con cada alta o baja de árbitro:
- se puede votar si `sinceSeq <= openedSeq` y no hubo baja antes de `openedSeq`;
- un árbitro que se da de alta después no vota disputas viejas;
- uno que se da de baja después sí puede votarlas.

Se usa un contador y no timestamps porque ordena cambios dentro del mismo bloque.

### Pagos por retiro

Ninguna función paga directamente salvo `withdraw()`. Aceptar, resolver o cobrar la fee suman a `credits[cuenta]`. Así, una cuenta que no puede recibir ETH no bloquea a nadie, que era un problema de la v1, y la reentrancia queda acotada a una función con `nonReentrant` (test I4).

### Invariantes

Se verifican después de cada paso en los tests:
- **Registry:** `balance = Σ escrow + Σ stakes de reportes vivos + Σ credits + treasury`, y `reserved <= escrow` en cada bounty.
- **Manager:** `balance = Σ pot de disputas abiertas + Σ (pot − pagado) de disputas resueltas + Σ credits`.

## 3. Off-chain y on-chain

El contenido (título, alcance, reporte, adjuntos, motivo de rechazo, argumento de la disputa) vive en Postgres y en disco. On-chain solo va un hash, calculado por el servidor, nunca por el cliente:

| Dato | Hash on-chain | Dónde se calcula |
|---|---|---|
| Bounty | `metadataHash` = keccak de título, alcance, empresa, recompensa y un salt | `apps/api/src/bounties/bounties.service.ts` |
| Reporte | `commitment` = keccak(chainId, registry, bountyId, autor, hash del contenido) | lo calcula el contrato (`BountyRegistry.commitmentOf`); la API usa la misma fórmula en `apps/api/src/chain/chain.ts` (`reportCommitment`) |
| Motivo de rechazo | `reasonHash` | `apps/api/src/reports/reports.service.ts` |
| Argumento de disputa | `evidenceHash` | `apps/api/src/reports/reports.service.ts` |

El `commitment` incluye al autor y al bounty, así que nadie puede copiar el reporte de otro y registrarlo como propio. Para que eso valga también on-chain, `submitReport` recibe solo el hash del contenido y el contrato arma el `commitment` con `msg.sender`. Si alguien copia la transacción pendiente de otro hunter (front-running), obtiene un `commitment` distinto que no coincide con ningún contenido guardado, y la transacción del hunter real igual entra (test R5b). El contrato además rechaza un `commitment` repetido.

## 4. Backend

### Indexador

El indexador (`apps/api/src/indexer/`) es la única parte que habla con la cadena:
1. Pide `getLogs` de las dos direcciones juntas, por tramos, con 2 bloques de confirmación.
2. Decodifica cada log con la ABI de su contrato. Si aparece un evento que no conoce, se frena y lo informa en `/indexer/status`, en vez de saltearlo.
3. En una sola transacción guarda cada evento en `chain_events` (único por `tx_hash, log_index`), aplica su proyección y mueve el cursor.

Si la API se cae a mitad de un tramo, la transacción se deshace y el tramo se vuelve a procesar sin duplicados. Reconstruir la base desde cero da exactamente el mismo resultado (tests en `apps/api/test/indexer.test.mjs`).

La API no tiene ningún `readContract`; el CI falla si aparece uno.

### Sesiones

- **Nonce:** se guarda en Postgres, vence a los 5 minutos y se usa una sola vez. El mensaje sigue el formato Sign-In with Ethereum, con dominio, chain id y nonce.
- **Sesión:** se guarda como `sha256(token)`, vence a las 8 horas y se puede revocar con logout.
- **Roles:** se leen en cada request desde las tablas que llena el indexador. El dueño del registry es admin; una empresa aprobada on-chain es empresa; un árbitro activo es árbitro. No hay cache en memoria ni variable de entorno de admin.

## 5. Bugs de la v1 y cómo los resuelve la v2

| Bug de v1 | v2 |
|---|---|
| `registerBounty()` abierto: cualquiera bloqueaba el pool de arbitraje | Solo los registries habilitados abren disputas, y cada disputa se paga con su propia fee (test D1) |
| `lastRejectedAt = 0` reseteaba la ventana de otros reportes | Cada reporte tiene su propio `rejectedAt` (test de regresión) |
| Había que resolver los reportes en orden estricto | La reserva por reporte permite cualquier orden (test de regresión) |
| `uint8 activeReports` tope de 255 | Contadores anchos (test con 256 reportes) |
| Un árbitro que revertía bloqueaba la finalización | Pagos por retiro |
| Un árbitro dado de baja seguía votando sus disputas | Elegibilidad fijada al abrir la disputa (test D3) |
| Un segundo UPHELD sobre un bounty cerrado quedaba trabado | Cada reporte vivo tiene su reserva |
| Jurado sorteado con `prevrandao` | Votan todos los elegibles |
| `submitReport` aceptaba cualquier `commitment`: copiando la transacción de otro se podía cobrar su reporte | El contrato calcula el `commitment` con `msg.sender` (test R5b) |
| La empresa podía no contestar nunca un reporte | Plazo de respuesta por bounty; vencido, el hunter disputa (tests R15, R16) |

## 6. Matriz de permisos

La API nunca permite más de lo que permite la cadena: cada movimiento de plata es una transacción firmada por la wallet y validada por `msg.sender`.

| Acción | Contrato | API |
|---|---|---|
| Aprobar o revocar empresas, sumar o quitar árbitros, cambiar parámetros | `onlyOwner` | consola admin (dueño del registry) |
| Publicar bounty | empresa aprobada | `POST /bounties/drafts` (empresa) |
| Agregar o retirar escrow | la empresa del bounty, solo lo libre | `POST /bounties/:id/fund`, `/withdraw` |
| Reportar | cualquiera menos la empresa del bounty, con stake | `POST /reports` |
| Leer un reporte | | autor; la empresa del bounty cuando está on-chain; árbitros elegibles de su disputa |
| Aceptar o rechazar | la empresa del bounty | `POST /reports/:c/accept`, `/reject` |
| Disputar | el autor, con la fee | `POST /reports/:c/dispute` |
| Ver o votar una disputa | árbitro elegible | `GET /disputes`, `POST /disputes/:id/vote` |
| Resolver, cerrar un rechazo | cualquiera, cuando corresponde | `POST /disputes/:id/resolve`, `/reports/:c/finalize` |
| Retirar saldo | la cuenta dueña del saldo | `GET /credits/mine` |

El dueño maneja roles y parámetros futuros, pero no puede mover fondos ni cambiar una disputa abierta. Tampoco puede leer el contenido de los reportes: la consola admin muestra solo datos de la cadena.

## 7. Qué se dejó afuera, y por qué

- **Sorteo de jurado o VRF:** más superficie, y con pocos árbitros votan todos.
- **Votación commit-reveal:** evita que un árbitro copie a otro, pero duplica las transacciones.
- **Premiar a quien vota con la mayoría (como Kleros):** cambia los incentivos y suma reglas que hay que defender.
- **Escalada automática si la empresa no responde:** el hunter tiene la reserva garantizada y la empresa puede aceptar en cualquier momento.
- **Detección de duplicados on-chain:** un duplicado se rechaza y, si se disputa, deciden los árbitros.
- **Pausa y contratos actualizables:** más poder para el dueño, que es justo lo que se quiere limitar.

## 8. Supuestos y riesgos

- **El dueño elige a los árbitros.** Un panel deshonesto puede fallar mal; es un supuesto de gobierno, declarado.
- **Todo el escrow está en un contrato.** Un bug de contabilidad afecta a todos los bounties. Lo mitigan los invariantes chequeados en los tests; no hay auditoría externa.
- **Alguien tiene que apretar Resolver o Cerrar el rechazo.** La UI le muestra el botón a quien corresponda.
- **Demora:** con 2 confirmaciones, la UI se actualiza unos 25 a 40 segundos después de una transacción en Sepolia.
