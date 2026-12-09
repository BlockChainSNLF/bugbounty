# Contracts

- `BountyRegistry.sol`: guarda todos los bounties como structs, con el escrow, los reportes, aceptar y rechazar. Es el contrato *arbitrable*.
- `DisputeManager.sol`: árbitros, disputas, votos y fees. Es el *arbitrator*.
- `Arbitration.sol`: interfaces `IArbitrator` e `IArbitrable` y el enum `Ruling`, siguiendo el patrón de ERC-792.
- `mocks/`: contratos que solo usan los tests.

El porqué de cada regla está en [`../docs/DESIGN.md`](../docs/DESIGN.md) y el diagrama de estados en [`diagram.md`](diagram.md).

## Scripts

```bash
npm test                 # 39 tests: unitarios, integración, invariantes y regresiones de v1
npm run node             # nodo local de Hardhat
npm run deploy:local     # deploy + bootstrap contra el nodo local
npm run deploy:sepolia   # deploy + bootstrap en Sepolia
npm run export:abis      # compila y copia las ABIs a packages/shared/src/contracts-v2.ts
```

`deploy:*` lee `ARBITRATOR_ADDRESSES`, `COMPANY_ADDRESSES` y, si hace falta, `DISPUTE_FEE_ETH`, `VOTING_PERIOD_SECONDS`, `MIN_PANEL`, `STAKE_BPS` y `DISPUTE_WINDOW_SECONDS`.

Después de cambiar un contrato hay que correr `npm run export:abis`, para que la API y la web usen la ABI nueva.
