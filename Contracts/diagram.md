# Estados de un reporte

```mermaid
stateDiagram-v2
    [*] --> PENDING: submitReport (stake + reserva de la recompensa)
    PENDING --> ACCEPTED: acceptReport
    PENDING --> REJECTED: rejectReport (con hash del motivo)
    REJECTED --> ACCEPTED: acceptReport
    REJECTED --> DISPUTED: openDispute (paga la fee, ronda 1 o 2)
    REJECTED --> REJECTION_FINAL: finalizeRejection (pasó la ventana y hay panel)
    DISPUTED --> ACCEPTED: rule(UPHELD)
    DISPUTED --> REJECTION_FINAL: rule(DISMISSED)
    DISPUTED --> REJECTED: rule(NO_QUORUM) en la ronda 1
    DISPUTED --> NO_DECISION: rule(NO_QUORUM) en la ronda 2
    ACCEPTED --> [*]
    REJECTION_FINAL --> [*]
    NO_DECISION --> [*]
```

# Qué pasa con la plata

| Estado final | Hunter | Empresa | Árbitros |
|---|---|---|---|
| ACCEPTED por la empresa | recompensa + stake | se libera la reserva de la fee | nada |
| ACCEPTED por disputa (UPHELD) | recompensa + stake + la fee que pagó | paga recompensa + fee | se reparten la fee |
| REJECTION_FINAL | pierde el stake (se quema) | se libera la reserva | se reparten la fee si hubo disputa |
| NO_DECISION | recupera stake y fees | se libera la reserva | nada |
