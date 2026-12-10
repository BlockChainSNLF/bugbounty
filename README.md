# BugBounty Grid

Plataforma de bug bounty sobre Sepolia. Las empresas publican bounties con la recompensa en escrow, los hunters reportan vulnerabilidades y, si la empresa rechaza un reporte, un panel de árbitros decide.

- `Contracts/`: contratos en Solidity (Hardhat 3).
  - `BountyRegistry`: todos los bounties, el escrow y los reportes.
  - `DisputeManager`: árbitros, votos y fees de disputa.
- `apps/api`: API en NestJS con Postgres. Login con wallet, contenido off-chain de los reportes, adjuntos e indexador de eventos.
- `apps/web`: web para empresas, hunters y árbitros (Next.js + wagmi).
- `apps/admin`: consola del dueño de los contratos.
- `packages/shared`: ABIs, tipos y helpers de hash compartidos.
- `docs/`: diseño, recorrido de un pedido y preguntas para la defensa.

## Cómo funciona

1. La empresa publica un bounty. La API guarda el título y el alcance, y devuelve el hash que va on-chain. La empresa elige un plazo de respuesta, firma `createBounty` y bloquea la recompensa más una fee de disputa.
2. El hunter escribe el reporte. La API guarda el contenido y los adjuntos y devuelve su hash. El hunter firma `submitReport` con un stake chico y el contrato arma el `commitment` con la dirección del hunter.
3. La empresa acepta, y el hunter cobra recompensa más stake, o rechaza con un motivo. Si no contesta dentro del plazo, el hunter puede disputar directamente.
4. Si la rechaza, el hunter puede abrir una disputa pagando la fee. Votan todos los árbitros que eran elegibles cuando se abrió la disputa.
5. El indexador lee los eventos de los dos contratos y los guarda en Postgres. La API y la web leen solo de la base.

El detalle de cada regla está en [`docs/DESIGN.md`](docs/DESIGN.md).

## Requisitos

- Node.js 22.13 o más nuevo; la versión está fijada en `.nvmrc`.
- Docker, para el Postgres local.

## Comandos

```bash
npm install
npm --prefix Contracts install
docker compose up -d postgres

npm run build:shared
npm run dev:api
npm run dev:web
npm run dev:admin

npm --prefix Contracts test
npm --workspace @bugbounty/api test
npm run build
npm run lint
```

Los tests de la API necesitan un Postgres vacío en `DATABASE_URL`, porque borran el schema.

## Arranque local con una red de prueba

Lo que se usó para probar el flujo completo fue `anvil` (de Foundry) con el chain id de Sepolia, así la web y las wallets no cambian de red:

1. Copiar `.env.example` a `.env`.
2. Levantar la red: `anvil --chain-id 11155111`.
3. Desplegar los contratos con las cuentas de prueba de anvil:

   ```bash
   ARBITRATOR_ADDRESSES=0x...,0x...,0x...,0x... \
   COMPANY_ADDRESSES=0x... \
   DEPLOYMENT_OUT=/tmp/local-deployment.json \
   npm --prefix Contracts run deploy:local
   ```

   El script deploya `DisputeManager` y `BountyRegistry`, los conecta, registra árbitros y empresas, y escribe las direcciones y el bloque inicial. Sin `DEPLOYMENT_OUT` escribe en `packages/shared/src/deployments/<chainId>.json`, que es el archivo de Sepolia: para pruebas locales conviene mandarlo a otro lado.
4. Completar en `.env`: `RPC_URL=http://127.0.0.1:8545`, `NEXT_PUBLIC_RPC_URL` igual, `REGISTRY_ADDRESS`, `DISPUTE_MANAGER_ADDRESS`, `START_BLOCK` y `CONFIRMATIONS=0`.
5. Levantar API, web y admin.

La cuenta que deploya es la dueña de los dos contratos y entra a la consola admin. Para usar el nodo de Hardhat (`npm --prefix Contracts run node`, chain id 31337) hay que poner `CHAIN_ID=31337` y `NEXT_PUBLIC_CHAIN_ID=31337`; ese camino no se probó de punta a punta.

## Deploy en Sepolia

1. Cargar las claves con las variables de configuración de Hardhat: `SEPOLIA_RPC_URL` y `SEPOLIA_PRIVATE_KEY`. No se commitean.
2. Ejecutar `npm --prefix Contracts run deploy:sepolia` con `ARBITRATOR_ADDRESSES` (al menos `minPanel + 1`) y `COMPANY_ADDRESSES`.
3. Commitear el JSON de `packages/shared/src/deployments/11155111.json`.
4. En el server de la API: `REGISTRY_ADDRESS`, `DISPUTE_MANAGER_ADDRESS`, `START_BLOCK`, `RPC_URL`, `CHAIN_ID=11155111` y una base nueva. La API aplica las migraciones al arrancar y el indexador recorre desde `START_BLOCK`.

## Variables del indexador

| Variable | Por defecto | Qué hace |
|---|---|---|
| `CONFIRMATIONS` | 2 | Bloques que espera antes de indexar |
| `MAX_LOG_RANGE` | 9 | Bloques por `getLogs` (los RPC gratis limitan el rango) |
| `MAX_CHUNKS_PER_SYNC` | 20 | Pedidos de `getLogs` por vuelta |
| `SYNC_INTERVAL_MS` | 15000 | Cada cuánto corre el indexador |
