# clean-miden-fe

Single-file repro. Connect MidenFi → **position** (note tag → pool) → **reclaim** (manual).

Pool tag: `mtst1azplz9r5fyw36grz8s92cenuns80075k`

Open uses `CustomTransaction(signer, signer)` — the note tag targets the pool,
but the tx executes on your wallet. Passing the pool as `recipientAddress` plus
`sync()` makes MidenFi auto-detect the note as reclaimable (beneficiary = wallet).
Reclaim uses `importNotes` explicitly.

```bash
cd examples/clean-miden-fe && npm install --legacy-peer-deps && npm run dev
```

POSITION masm inlined at bottom of `src/main.tsx`.
