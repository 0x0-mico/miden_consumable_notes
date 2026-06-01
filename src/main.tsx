import {
  AccountId,
  createP2IDENote,
  Note,
  NoteArray,
  NoteVisibility,
  TransactionRequestBuilder,
} from '@miden-sdk/miden-sdk';
import {
  ConsumeTransaction,
  CustomTransaction,
  MidenWalletAdapter,
  MidenWalletName,
  PrivateDataPermission,
  Transaction,
  TransactionType,
  useWallet,
  WalletAdapterNetwork,
  WalletModalProvider,
  WalletMultiButton,
  WalletProvider,
} from '@miden-sdk/miden-wallet-adapter';
import '@miden-sdk/miden-wallet-adapter/styles.css';
import { MidenProvider, useMiden } from '@miden-sdk/react';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

const midenWalletAdapters = [new MidenWalletAdapter({ appName: 'position-consume' })];
const poolAccountId = AccountId.fromBech32('mtst1azplz9r5fyw36grz8s92cenuns80075k');

/** Reclaim enabled (non-zero); timelock 0 = unlocked at any block height. */
const P2IDE_RECLAIM_AFTER = 1;
const P2IDE_TIMELOCK_UNTIL = 0;

function App() {
  const { isReady } = useMiden();
  const { connected, address, select, requestTransaction, requestAssets, requestConsume } = useWallet();
  const [p2ideNote, setP2ideNote] = useState<Note | null>(null);
  const [message, setMessage] = useState('');

  useEffect(() => {
    select(MidenWalletName);
  }, [select]);

  async function p2ideMain(step: 'open' | 'reclaim') {
    if (!isReady || !connected || !address || !requestTransaction) {
      setMessage('connect wallet first');
      return;
    }
    try {
      setMessage('');
      if (step === 'open') {
        if (!requestAssets) return;
        const walletAssets = await requestAssets();
        const firstWalletAsset = walletAssets[0];
        if (!firstWalletAsset) {
          setMessage('wallet has no assets');
          return;
        }
        const fungibleFaucetId = AccountId.fromBech32(firstWalletAsset.faucetId);
        const fungibleAmount = BigInt(firstWalletAsset.amount) / BigInt(10);
        const noteBuilt = createP2IDENote({
          from: poolAccountId,
          to: poolAccountId,
          assets: { token: fungibleFaucetId, amount: fungibleAmount },
          type: NoteVisibility.Public,
          reclaimAfter: P2IDE_RECLAIM_AFTER,
          timelockUntil: P2IDE_TIMELOCK_UNTIL,
        });
        console.log("Note created.")
        const openRequest = new TransactionRequestBuilder()
          .withOwnOutputNotes(new NoteArray([noteBuilt]))
          .build();
        await requestTransaction(
          new Transaction(
            TransactionType.Custom,
            new CustomTransaction(address, address, openRequest),
          ),
        );
        console.log("Note sent.")
        setP2ideNote(noteBuilt);
        setMessage(`sent P2IDE ${noteBuilt.id()} → pool`);
        return;
      }
      if (!p2ideNote) {
        setMessage('send P2IDE note first');
        return;
      }
      const noteAsset = p2ideNote.assets().fungibleAssets()[0];
      if (!noteAsset) {
        setMessage('note has no fungible asset');
        return;
      }
      await requestConsume?.(
        new ConsumeTransaction(
          noteAsset.faucetId().toString(),
          p2ideNote.id().toString(),
          'public',
          Number(noteAsset.amount()),
          p2ideNote.serialize(),
        ),
      );
      setMessage(`reclaimed ${p2ideNote.id()}`);
      setP2ideNote(null);
    } catch (error) {
      setMessage(String(error));
    }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: '#111', color: '#eee', padding: 16 }}>
      <p>P2IDE repro — pool target {poolAccountId.toString()}</p>
      <WalletMultiButton />
      {connected && address && <p>wallet: {address}</p>}
      <button type='button' disabled={!connected || !isReady} onClick={() => p2ideMain('open')}>
        send P2IDE note
      </button>
      <button type='button' disabled={!p2ideNote || !connected} onClick={() => p2ideMain('reclaim')}>
        reclaim (ConsumeTransaction)
      </button>
      {p2ideNote && <p>note: {p2ideNote.id().toString()}</p>}
      {p2ideNote && <p>script root: {p2ideNote.script().root().toHex()}</p>}
      {message && <p>{message}</p>}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <WalletProvider
    wallets={midenWalletAdapters}
    network={WalletAdapterNetwork.Testnet}
    privateDataPermission={PrivateDataPermission.UponRequest}
    autoConnect
  >
    <WalletModalProvider>
      <MidenProvider config={{ rpcUrl: 'testnet', prover: 'local', autoSyncInterval: 0 }}>
        <App />
      </MidenProvider>
    </WalletModalProvider>
  </WalletProvider>,
);
