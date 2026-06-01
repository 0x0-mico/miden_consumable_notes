import {
  AccountId,
  Address,
  Felt,
  FeltArray,
  FungibleAsset,
  Note,
  NoteArray,
  NoteAssets,
  NoteMetadata,
  NoteRecipient,
  NoteStorage,
  NoteTag,
  NoteType,
  TransactionRequestBuilder,
  Word,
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
const P2IDE_RECLAIM_BLOCK_HEIGHT = 1n;
const P2IDE_TIMELOCK_BLOCK_HEIGHT = 0n;

function App() {
  const { client, isReady } = useMiden();
  const { connected, address, select, requestTransaction, requestAssets, requestConsume } = useWallet();
  const [p2ideNote, setP2ideNote] = useState<Note | null>(null);
  const [message, setMessage] = useState('');

  useEffect(() => {
    select(MidenWalletName);
  }, [select]);

  async function p2ideMain(step: 'open' | 'reclaim') {
    if (!client || !isReady || !connected || !address || !requestTransaction) {
      setMessage('connect wallet first');
      return;
    }
    const walletAccountId = Address.fromBech32(address).accountId();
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
        const noteBuilt = await buildP2ideNote(
          client,
          poolAccountId,
          walletAccountId,
          fungibleFaucetId,
          fungibleAmount,
        );
        const openRequest = new TransactionRequestBuilder()
          .withOwnOutputNotes(new NoteArray([noteBuilt]))
          .build();
        await requestTransaction(
          new Transaction(
            TransactionType.Custom,
            new CustomTransaction(address, address, openRequest),
          ),
        );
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

/** Compile P2IDE masm and assemble note (4 storage items). */
async function buildP2ideNote(
  client: NonNullable<ReturnType<typeof useMiden>['client']>,
  targetAccountId: AccountId,
  senderAccountId: AccountId,
  fungibleFaucetId: AccountId,
  fungibleAmount: bigint,
) {
  const webClient = client as unknown as {
    waitForIdle(): Promise<void>;
    _serializeWasmCall<T>(fn: () => Promise<T> | T): Promise<T>;
    createCodeBuilder(): {
      compileNoteScript(code: string): unknown;
    };
  };
  await webClient.waitForIdle();
  const p2ideScript = await webClient._serializeWasmCall(() =>
    webClient.createCodeBuilder().compileNoteScript(MASM_P2IDE),
  );
  return new Note(
    new NoteAssets([new FungibleAsset(fungibleFaucetId, fungibleAmount)]),
    new NoteMetadata(
      senderAccountId,
      NoteType.Public,
      NoteTag.withAccountTarget(targetAccountId),
    ),
    new NoteRecipient(
      Word.newFromFelts([0, 1, 2, 3].map(
        () => new Felt(BigInt(Math.floor(Math.random() * 0x1_0000_0000))),
      )),
      p2ideScript as never,
      new NoteStorage(
        new FeltArray([
          targetAccountId.suffix(),
          targetAccountId.prefix(),
          new Felt(P2IDE_RECLAIM_BLOCK_HEIGHT),
          new Felt(P2IDE_TIMELOCK_BLOCK_HEIGHT),
        ]),
      ),
    ),
  );
}

const MASM_P2IDE = `use miden::protocol::active_account
use miden::protocol::account_id
use miden::protocol::active_note
use miden::protocol::tx
use miden::standards::wallets::basic->basic_wallet

# ERRORS
# =================================================================================================

const ERR_P2IDE_UNEXPECTED_NUMBER_OF_STORAGE_ITEMS="P2IDE note expects exactly 4 note storage items"

const ERR_P2IDE_RECLAIM_ACCT_IS_NOT_SENDER="failed to reclaim P2IDE note because the reclaiming account is not the sender"

const ERR_P2IDE_RECLAIM_HEIGHT_NOT_REACHED="failed to reclaim P2IDE note because the reclaim block height is not reached yet"

const ERR_P2IDE_RECLAIM_DISABLED="P2IDE reclaim is disabled"

const ERR_P2IDE_TIMELOCK_HEIGHT_NOT_REACHED="failed to consume P2IDE note because the note is still timelocked"

# HELPER PROCEDURES
# =================================================================================================

#! Helper procedure to check if the P2IDE note is unlocked.
#!
#! Inputs:  [current_block_height, timelock_block_height]
#! Outputs: [current_block_height]
proc assert_unlocked
    dup movdn.2
    # => [current_block_height, timelock_block_height, current_block_height]

    # check timelock_block_height <= current_block_height
    lte assert.err=ERR_P2IDE_TIMELOCK_HEIGHT_NOT_REACHED
    # => [current_block_height]
end

#! Helper procedure which adds the note assets to the sender account.
#!
#! Checks if P2IDE reclaim is enabled and if true, if reclaim height has been reached.
#!
#! Inputs:  [account_id_suffix, account_id_prefix, current_block_height, reclaim_block_height]
#! Outputs: []
#!
#! Panics if:
#! - the reclaim of the active note is disabled.
#! - the reclaim block height is not reached yet.
#! - the account attempting to reclaim the note is not the sender account.
proc reclaim_note
    # check that the reclaim of the active note is enabled
    movup.3 dup neq.0 assert.err=ERR_P2IDE_RECLAIM_DISABLED
    # => [reclaim_block_height, account_id_suffix, account_id_prefix, current_block_height]

    # now check that sender is allowed to reclaim, reclaim block height <= current block height
    movup.3
    # => [current_block_height, reclaim_block_height, account_id_suffix, account_id_prefix]

    lte assert.err=ERR_P2IDE_RECLAIM_HEIGHT_NOT_REACHED
    # => [account_id_suffix, account_id_prefix]

    # if active account is not the target, we need to ensure it is the sender
    exec.active_note::get_sender
    # => [sender_account_id_suffix, sender_account_id_prefix, account_id_suffix, account_id_prefix]

    # ensure active account ID = sender account ID
    exec.account_id::is_equal assert.err=ERR_P2IDE_RECLAIM_ACCT_IS_NOT_SENDER
    # => []

    # add note assets to account
    exec.basic_wallet::add_assets_to_account
    # => []
end

#! Extended Pay-to-ID note script (Reclaimable & Timelockable)
#!
#! Adds all assets from the note to the account if all of the following conditions are true:
#! - The transaction's reference block number is greater than or equal to the note's timelock block height.
#! - Any of the following conditions is true:
#!   - The account ID against which the transaction is executed matches the note's target account id.
#!   - The account ID against which the transaction is executed matches the note's sender account id and
#!     the transaction's reference block number is greater than or equal to the note's reclaim block height.
#!
#! Requires that the account exposes:
#! - miden::standards::wallets::basic::receive_asset procedure.
#!
#! Inputs:  []
#! Outputs: []
#!
#! Note storage is assumed to be as follows:
#! - target_account_id is the ID of the account for which the note is intended.
#! - reclaim_block_height is the block height at which the note can be reclaimed by the sender.
#! - timelock_block_height is the block height at which the note can be consumed by the target.
#!
#! Panics if:
#! - The account does not expose miden::standards::wallets::basic::receive_asset procedure.
#! - The note is consumed before the timelock expired, i.e. the transaction's reference block
#!   number is less than the timelock block height.
#! - Before reclaim block height: the account ID of the executing account is not equal to the specified
#!   account ID.
#! - At and after reclaim block height: the account ID of the executing account is not equal to
#!   the specified account ID or sender account ID.
#! - The same non-fungible asset already exists in the account.
#! - Adding a fungible asset would result in an amount overflow, i.e., the total amount would be
#!   greater than 2^63.
@note_script
pub proc main
    # store the note storage to memory starting at address 0
    push.0 exec.active_note::get_storage
    # => [num_storage_items]

    # make sure the number of storage items is 4
    eq.4 assert.err=ERR_P2IDE_UNEXPECTED_NUMBER_OF_STORAGE_ITEMS
    # => []

    # read the target account ID, reclaim block height, and timelock_block_height from the note storage
    push.0 mem_loadw_le
    # => [target_account_id_suffix, target_account_id_prefix, reclaim_block_height, timelock_block_height]

    movup.3
    # => [timelock_block_height, target_account_id_suffix, target_account_id_prefix, reclaim_block_height]

    # read the current block number
    exec.tx::get_block_number
    # => [current_block_height, timelock_block_height, target_account_id_suffix, target_account_id_prefix, reclaim_block_height]

    # assert note is unlocked
    exec.assert_unlocked
    # => [current_block_height, target_account_id_suffix, target_account_id_prefix, reclaim_block_height]

    # get active account id
    exec.active_account::get_id dup.1 dup.1
    # => [account_id_suffix, account_id_prefix, account_id_suffix, account_id_prefix, current_block_height, target_account_id_suffix, target_account_id_prefix, reclaim_block_height]

    # determine if the active account is the target account
    movup.6 movup.6 exec.account_id::is_equal
    # => [is_target, account_id_suffix, account_id_prefix, current_block_height, reclaim_block_height]

    if.true
        # we can safely consume the note since the active account is the target of the note
        dropw exec.basic_wallet::add_assets_to_account
        # => []

    else
        # checks if active account is sender and if reclaim is enabled
        exec.reclaim_note
        # => []
    end

    # => []
end
`;
