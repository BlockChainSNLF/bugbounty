# Preguntas para la defensa

Respuestas cortas, con dónde mirar en el código. La práctica es que cada integrante pueda contestar cualquiera sin leer.

## Contratos

**1. ¿Por qué dos contratos y no uno?**
Separan dos responsabilidades: la plata (escrow, reportes, pagos) en `BountyRegistry` y el arbitraje en `DisputeManager`. El mecanismo de disputas se puede cambiar para bounties nuevos sin tocar el contrato que tiene los fondos. Se comunican con el patrón Arbitrable/Arbitrator (ERC-792). Ver `docs/DESIGN.md` §1.

**2. ¿Por qué no un contrato por bounty, como en la v1?**
Obliga a indexar N direcciones, cuesta un deploy por bounty y el auto-registro de cada bounty en el contrato de disputas permitía que cualquiera bloqueara el pool de arbitraje.

**3. ¿Qué pasa si los árbitros no votan?**
Vence el plazo y `resolve` da NO_QUORUM: la fee vuelve al hunter y el reporte vuelve a REJECTED con una ventana nueva. Si pasa dos veces (`MAX_ROUNDS = 2`), el reporte queda en NO_DECISION y el hunter recupera el stake. `DisputeManager.resolve`, `BountyRegistry.rule`.

**4. ¿Qué pasa con un empate?**
Es DISMISSED: el hunter no convenció a la mayoría. Test D6.

**5. ¿Cómo se calcula el quórum?**
Mayoría de los elegibles al abrir la disputa: `eligible / 2 + 1`. Los elegibles son los árbitros activos menos el hunter y la empresa si son árbitros. Se resuelve antes del plazo si un lado llega al quórum.

**6. ¿Quién puede votar una disputa?**
Quien era árbitro activo cuando se abrió, salvo el hunter y la empresa. Se compara el número de secuencia del alta (y de la baja) con el de la apertura. `DisputeManager.canVote`.

**7. ¿Por qué un número de secuencia y no timestamps?**
Varios cambios de roles pueden caer en el mismo bloque, con el mismo timestamp. El contador los ordena siempre. Además, el dueño no puede sumar o sacar votantes de una disputa ya abierta.

**8. ¿A dónde va el stake de un rechazo firme?**
A la tesorería de la plataforma, que retira el dueño con `withdrawTreasury`. Si fuera a la empresa, tendría incentivo para rechazar. Si fuera a los árbitros, para votar en contra del hunter. El dueño no rechaza ni vota, y los árbitros cobran lo mismo gane quien gane. Hoy el dueño elige a los árbitros; el plan es un pool automático con puntaje, y ahí el dueño ya no puede influir en ninguna disputa.

**9. ¿Para qué sirve el stake?**
Hace que el spam cueste plata. El hunter honesto lo recupera si lo aceptan o si no hay decisión.

**10. ¿Quién paga la fee de disputa?**
La adelanta el hunter. Si gana (UPHELD), la empresa se la devuelve desde el escrow: "paga el que pierde". La fee se reparte entre los árbitros que votaron.

**11. ¿Por qué una recompensa por reporte y no un solo ganador?**
Es como funcionan los programas reales. Además permite reservar plata por reporte: siempre hay fondos para pagar, los reportes se resuelven en cualquier orden y un segundo reporte ganado nunca se traba (bug C8 de la v1).

**12. ¿Qué significa "reservar" un reporte?**
Al enviarse, cada reporte separa `recompensa + fee` del escrow. Si no hay escrow libre para eso, `submitReport` revierte. La empresa solo puede retirar lo que no está reservado.

**13. ¿Puede la empresa vaciar el escrow cuando ve un reporte bueno?**
No. La recompensa de ese reporte ya está reservada y `withdrawFromBounty` solo deja sacar lo libre (test R10).

**14. ¿Qué puede hacer el dueño de los contratos?**
Aprobar o revocar empresas, sumar o quitar árbitros, cambiar parámetros para bounties y disputas nuevos y cambiar el arbitrator de bounties nuevos. No puede mover fondos, cambiar una disputa abierta ni cambiar las reglas de un bounty existente.

**15. ¿Por qué pagos por retiro (`credits` + `withdraw`)?**
Una cuenta que no puede recibir ETH no bloquea a nadie, y la única función que envía ETH tiene `nonReentrant` y pone el saldo en cero antes de enviar. Test I4.

**16. ¿Cómo se evita la reentrancia?**
Checks-effects-interactions (el estado se actualiza antes de la llamada externa), `ReentrancyGuard` en `withdraw`, `openDispute` y `resolve`, y `rule()` no llama a nadie.

**17. ¿Qué invariantes prueban?**
- **Registry:** saldo = escrow + stakes vivos + credits + tesorería, y reservado ≤ escrow.
- **Manager:** saldo = fees de disputas abiertas + fees no cobradas + credits.

Se chequean después de cada paso en los tests R13 y D8.

**18. ¿Qué bugs de la v1 corrigieron?**
Ocho, cada uno con su test. Por ejemplo: el pool bloqueable por `registerBounty` abierto, el reseteo global de la ventana de disputa, el orden estricto de reportes y el tope de 255 reportes. Lista completa en `docs/DESIGN.md` §5.

## Backend

**19. ¿Por qué indexar eventos en vez de leer el contrato?**
Leer el contrato por cada request no escala: una llamada por bounty, por reporte y por disputa. Con eventos, la base tiene el estado completo y la API responde con una consulta SQL. La API no tiene ningún `readContract` y el CI lo verifica.

**20. ¿Cómo evitan procesar dos veces un evento?**
`chain_events` tiene clave única `(tx_hash, log_index)`. Solo se aplica la proyección si el insert agregó una fila. Además, eventos, proyecciones y cursor se guardan en la misma transacción.

**21. ¿Qué pasa si la API se cae a mitad de un tramo?**
La transacción se deshace y el cursor no avanza. Al volver, el tramo se procesa entero de nuevo, sin duplicados. Test "a chunk that fails halfway".

**22. ¿Qué pasa si aparece un evento que el indexador no conoce?**
Se frena y lo informa en `/indexer/status` en vez de saltearlo, para no dejar la base incompleta sin que nadie se entere.

**23. ¿Y si hay un reorg?**
Esperan 2 confirmaciones antes de indexar. No hay manejo automático de reorgs más profundos; `npm run indexer:rebuild` vacía las tablas de cadena y el indexador reprocesa desde `START_BLOCK`; el resultado es idéntico. Test de replay.

**24. ¿Cómo se relaciona el reporte off-chain con el on-chain?**
Por el `commitment`: un hash que calcula el servidor con la chain, el registry, el bounty, el autor y el hash del contenido. El contrato guarda ese hash y lo emite en `ReportSubmitted`; el indexador lo usa para unir las dos tablas.

**25. ¿Por qué el hash lo calcula el servidor y no el cliente?**
Si lo calculara el cliente, podría registrar un hash que no corresponde al contenido guardado.

## Sesiones y permisos

**26. ¿Qué pasa con las sesiones si se reinicia el servidor?**
Nada: nonces y sesiones están en Postgres. Test "keeps sessions and pending nonces valid after a restart".

**27. ¿Cómo evitan que se reuse una firma de login?**
El nonce se borra al usarse y el borrado exige que la fila exista. Una segunda verificación con la misma firma falla. Además el mensaje incluye dominio y chain (formato SIWE), así que una firma para otro sitio no sirve.

**28. ¿Por qué guardan el hash del token y no el token?**
Si se filtra la base, los tokens no sirven para entrar.

**29. ¿Cómo se decide el rol de un usuario?**
En cada request, desde las tablas que llena el indexador: dueño del registry = admin, empresa aprobada on-chain, árbitro activo. Si el admin revoca a una empresa, el cambio aplica en el siguiente request.

**30. ¿Quién puede leer el PoC de un reporte?**
El autor, la empresa del bounty (una vez que el reporte está on-chain) y los árbitros elegibles para una disputa sobre ese reporte. Ni otros árbitros ni el dueño de la plataforma. `ReportsService.assertCanView`.

**31. ¿Qué arreglaron de permisos respecto de la v1?**
Tres endpoints mostraban datos de más:
- cualquier usuario veía cualquier disputa con el PoC;
- cualquier empresa o árbitro listaba los reportes de cualquier bounty;
- cualquier árbitro leía cualquier reporte.

Ahora cada uno exige ser participante, y hay tests que verifican el 403.

## Supuestos

**32. ¿Qué pasa si los árbitros son deshonestos?**
Pueden fallar mal: es un supuesto de gobierno, y lo elige el dueño. Lo que no pueden hacer es mover fondos fuera de las reglas ni votar disputas en las que son parte.

**33. ¿Qué dejaron afuera?**
Sorteo de jurado, votación commit-reveal, premios por votar con la mayoría, escalada automática, duplicados on-chain, pausa y contratos actualizables. Cada uno suma superficie o poder para el dueño. `docs/DESIGN.md` §7.
