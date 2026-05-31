import {
  AccountId,
  AccountInterface,
  Address,
  Felt,
  FeltArray,
  FungibleAsset,
  NetworkId,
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
  TransactionType,
  WalletAdapterNetwork,
} from '@miden-sdk/miden-wallet-adapter-base';
import {
  MidenFiSignerProvider,
  useMidenFiWallet,
} from '@miden-sdk/miden-wallet-adapter-react';
import {
  MidenProvider,
  useMiden,
  useSigner,
  useSyncControl,
  useSyncState,
} from '@miden-sdk/react';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';

const POOL_ADDRESS = 'mtst1azplz9r5fyw36grz8s92cenuns80075k';
const poolAccountId = AccountId.fromBech32(POOL_ADDRESS);

function walletBech32(accountId: AccountId) {
  return accountId
    .toBech32(NetworkId.testnet(), AccountInterface.BasicWallet)
    .split('_')[0];
}

function App() {
  const signer = useSigner();
  const { client, isReady } = useMiden();
  const { address, requestTransaction, requestAssets, requestConsume } = useMidenFiWallet();
  const { sync } = useSyncState();
  const { pauseSync, resumeSync } = useSyncControl();
  const [note, setNote] = useState<Note | null>(null);
  const [msg, setMsg] = useState('');

  const wallet = address ? Address.fromBech32(address).accountId() : null;
  const connected = !!signer?.isConnected && !!address;
  const noteRoot = note ? note.script().root().toHex() : null;

  // Open: tx runs on the wallet account. Note tag/metadata target the pool,
  // but CustomTransaction recipient must stay the signer — otherwise MidenFi
  // treats the note as wallet-consumable after sync (beneficiary = wallet).
  async function submitOpenPosition(
    req: ReturnType<TransactionRequestBuilder['build']>,
  ) {
    if (!wallet || !requestTransaction) return;
    const senderBech32 = walletBech32(wallet);
    pauseSync();
    try {
      await sync();
      await requestTransaction({
        type: TransactionType.Custom,
        payload: new CustomTransaction(senderBech32, senderBech32, req),
      });
    } finally {
      resumeSync();
    }
  }

  // Reclaim: explicit importNotes — do not rely on wallet note discovery.
  async function submitReclaim(
    note: Note,
  ) {
    if (!wallet || !requestTransaction) return;
    pauseSync();
    try {
      let asset = note.assets().fungibleAssets()[0];
      await sync();
      await requestConsume?.({
        faucetId: asset.faucetId().toString(),
        noteId: note.id().toString(),
        noteType: "public",
        amount: Number(asset.amount()),
        noteBytes: note.serialize().toString()
      })
      // await requestTransaction({
      //   type: TransactionType.Consume,
      //   payload: new ConsumeTransaction(asset.faucetId().toString(), note.id().toString(), "public", Number(asset.amount()), note.serialize())
      // })
      await sync();
    } finally {
      resumeSync();
    }
  }

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: '#111',
        color: '#eee',
        padding: 16,
        overflow: 'auto',
      }}
    >
      <p>POSITION note repro — open with wallet asset, reclaim like ZoroSwap</p>
      <p>pool (note tag): {POOL_ADDRESS}</p>
      <p style={{ opacity: 0.7, fontSize: 14 }}>
        After open the note should sit on-chain for the pool. Reclaim below is
        manual only (importNotes), not wallet auto-consume.
      </p>

      <p>
        <strong>1. connect</strong> — MidenFi wallet = beneficiary
      </p>
      {connected
        ? <p>wallet: {address}</p>
        : <button type='button' onClick={() => signer?.connect()}>connect</button>}

      <p>
        <strong>2. position</strong> — first asset → POSITION.masm → note to pool
      </p>
      <button
        type='button'
        disabled={!connected || !isReady || !client}
        onClick={async () => {
          try {
            setMsg('');
            const a = (await requestAssets!())[0];
            if (!a || !client || !wallet) {
              setMsg('no assets in wallet');
              return;
            }
            const n = await buildPositionNote(
              client,
              poolAccountId,
              wallet,
              Address.fromBech32(a.faucetId).accountId(),
              BigInt(a.amount) / BigInt(10),
            );
            await submitOpenPosition(
              new TransactionRequestBuilder().withOwnOutputNotes(new NoteArray([n]))
                .build(),
            );
            setNote(n);
            setMsg(
              `opened POSITION ${n.id()} with ${a.amount} of ${a.faucetId} → pool`,
            );
          } catch (e) {
            setMsg(String(e));
          }
        }}
      >
        open position
      </button>

      <p>
        <strong>3. consume</strong> — CustomTransaction + importNotes
      </p>
      {note && (
        <>
          <p>note id: {note.id().toString()}</p>
          <p>note root: {noteRoot}</p>
        </>
      )}
      <button
        type='button'
        disabled={!note}
        onClick={async () => {
          if (!note) return;
          try {
            setMsg('');
            await submitReclaim(
              note,
            );
            setMsg(`reclaimed ${note.id()}`);
            setNote(null);
          } catch (e) {
            setMsg(String(e));
          }
        }}
      >
        reclaim position
      </button>

      {msg && <p>{msg}</p>}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <MidenFiSignerProvider appName='clean-miden-fe' network={WalletAdapterNetwork.Testnet}>
    <MidenProvider config={{ rpcUrl: 'testnet', autoSyncInterval: 0 }}>
      <App />
    </MidenProvider>
  </MidenFiSignerProvider>,
);

type ZoroWebClient = {
  waitForIdle(): Promise<void>;
  _serializeWasmCall<T>(fn: () => Promise<T> | T): Promise<T>;
  createCodeBuilder(): {
    linkModule(namespace: string, code: string): void;
    compileNoteScript(code: string): unknown;
  };
};

function generateRandomSerialNumber() {
  return Word.newFromFelts(
    [0, 1, 2, 3].map(
      () => new Felt(BigInt(Math.floor(Math.random() * 0x1_0000_0000))),
    ),
  );
}

function buildZoroNoteStorage({
  beneficiary,
  deadline,
  p2idTag,
  metadata2,
}: {
  beneficiary: AccountId;
  deadline: number;
  p2idTag: number;
  metadata2: bigint;
}) {
  return new NoteStorage(
    new FeltArray([
      new Felt(0n),
      new Felt(0n),
      new Felt(0n),
      new Felt(0n),
      new Felt(BigInt(deadline)),
      new Felt(BigInt(p2idTag)),
      new Felt(metadata2),
      new Felt(0n),
      beneficiary.suffix(),
      beneficiary.prefix(),
      new Felt(0n),
      new Felt(0n),
    ]),
  );
}

async function compileZoroNoteScript(
  client: ZoroWebClient,
  masmCode: string,
  libraries: Array<{ namespace: string; code: string }>,
) {
  const coreLibraries = [
    { namespace: 'zoro_miden::lib::math', code: MASM_MATH },
    { namespace: 'zoro_miden::lib::storage_utils', code: MASM_STORAGE_UTILS },
    { namespace: 'zoro_miden::lib::asset_utils', code: MASM_ASSET_UTILS },
    { namespace: 'zoro_miden::lib::output_note_utils', code: MASM_OUTPUT_NOTE_UTILS },
    { namespace: 'zoro_miden::note::common', code: MASM_COMMON },
    { namespace: 'zoroswap::zoropool', code: MASM_ZOROPOOL },
  ];

  await client.waitForIdle();
  return client._serializeWasmCall(() => {
    const builder = client.createCodeBuilder();
    for (const lib of [...coreLibraries, ...libraries]) {
      builder.linkModule(lib.namespace, lib.code);
    }
    return builder.compileNoteScript(masmCode);
  });
}

async function buildPositionNote(
  client: NonNullable<ReturnType<typeof useMiden>['client']>,
  poolAccountId: AccountId,
  userAccountId: AccountId,
  faucetId: AccountId,
  amount: bigint,
) {
  const webClient = client as unknown as ZoroWebClient;
  const script = await compileZoroNoteScript(webClient, MASM_POSITION, [
    { namespace: 'zoro_miden::note::respawn', code: MASM_RESPAWN },
    { namespace: 'zoro_miden::note::reclaim', code: MASM_RECLAIM },
  ]);

  const noteAssets = new NoteAssets([new FungibleAsset(faucetId, amount)]);
  const noteTag = NoteTag.withAccountTarget(poolAccountId);
  const metadata = new NoteMetadata(userAccountId, NoteType.Public, noteTag);

  const deadline = Date.now() + 999_999_999_999;
  const p2idTag = NoteTag.withAccountTarget(userAccountId).asU32();
  const inputs = buildZoroNoteStorage({
    beneficiary: userAccountId,
    deadline,
    p2idTag,
    metadata2: BigInt(0),
  });

  return new Note(
    noteAssets,
    metadata,
    new NoteRecipient(generateRandomSerialNumber(), script as never, inputs),
  );
}

// --- masm ---

const MASM_POSITION = `use miden::protocol::active_account
use miden::protocol::account_id
use miden::protocol::active_note
use miden::protocol::output_note
use miden::protocol::tx
use miden::protocol::asset
use miden::protocol::asset::ASSET_VALUE_MEMORY_OFFSET
use miden::protocol::asset::ASSET_SIZE
use miden::standards::wallets::basic->basic_wallet


use miden::core::sys

use zoroswap::zoropool
use zoro_miden::lib::asset_utils
use zoro_miden::note::common
use zoro_miden::note::respawn
use zoro_miden::note::reclaim

use common::AccountId
use common::bool
use common::DEFAULT_NUMBER_OF_STORAGE_ITEMS
use common::STORAGE_POINTER
use common::INPUT_ASSETS_POINTER
use common::OUTPUT_NOTE_ASSETS_START
use common::ARGUMENTS_WORD_2
const FREE_MEMORY_POINTER = 4000#use common::FREE_MEMORY_POINTER



# @todo consider moving to pointer to a standarised location - read it from common library
const SELL_ASSET_POINTER = FREE_MEMORY_POINTER
const SELL_ASSET_AMOUNT_POINTER = SELL_ASSET_POINTER + 3
const BUY_ASSET_POINTER = SELL_ASSET_POINTER + 4
const BUY_ASSET_AMOUNT_POINTER = BUY_ASSET_POINTER + 3
const BUY_ASSET_END = BUY_ASSET_POINTER + 3




# META
# =================================================================================================
# ZTD stands for Zoro Trader Deposit 

# ERRORS
# =================================================================================================


const ERR_ZTD_RECLAIM_NOT_INITIATED="failed to reclaim ZTD note because the reclaim has not been initiated"


# CONSTANTS
# =================================================================================================
const NUMBER_OF_STORAGE_ITEMS = DEFAULT_NUMBER_OF_STORAGE_ITEMS
const NUMBER_OF_ARGUMENT_WORDS = 4

# ARGUMENTS
# =================================================================================================
# TRADE_ARGS_START = ARGUMENTS_WORD_2 
#
# TRADE_ARGS_0 = TRADE_ARGS_START
# TRADE_ARGS_1 = TRADE_ARGS_START + 4
#
# TRADE_SELL_ASSET_POINTER = TRADE_ARGS_0    [SELL_ASSET]
# TRADE_BUY_ASSET_POINTER  = TRADE_ARGS_1    [BUY_ASSET]

proc get_sell_asset_argument(word_padding: word) -> word
    push.2 exec.common::get_argument_word_by_index
end

proc get_sell_asset_amount_argument() -> felt
    padw exec.get_sell_asset_argument exec.asset_utils::get_amount_c
end
    

proc get_buy_asset_argument(word_padding: word) -> word
    push.3 exec.common::get_argument_word_by_index
end

proc get_buy_asset_amount_argument() -> felt
    padw exec.get_buy_asset_argument exec.asset_utils::get_amount_c
end


# SETTERS
# =================================================================================================
proc set_sell_asset(key: word)
    mem_storew_le.SELL_ASSET_POINTER
end

proc set_buy_asset(key: word)
    mem_storew_le.BUY_ASSET_POINTER
end


# HELPER PROCEDURES
# =================================================================================================




#! Helper procedure which ensures the validity of passed arguments
#!
#! Checks if ZTD signature is valid, and maybe provided arguments validity
#!
#! Inputs:  []
#! Outputs: [bool]
#!
#! Panics if:
#! - the reclaim of the active note is disabled.
#! - the reclaim block height is not reached yet.
#! - the account attempting to reclaim the note is not the sender account.
proc is_note_consumption_permitted() -> bool
    exec.common::has_arguments_from_advicemap
    if.true
        ## read arguments from memory stack to memory using ARGSS_POINTER

        ## validate signature
        # => [SIG...]
        exec.validate_signature
        # => [is signature valid]
        ## maybe other checks
    else
        push.0
    end

    exec.sys::truncate_stack
end

#! Inputs:  [SIG...]
#! Outputs: [bool]
#! this is a stub and always returns true
proc validate_signature
    push.1
    exec.sys::truncate_stack
end

#! Outputs: [bool]
#! Outputs if recalim is possible
#! At this points it's a stub and always returns true
proc has_reclaim_been_initiated() -> bool
    push.1
    exec.sys::truncate_stack
end





proc get_expected_asset_from_signed_args(_padding: word) -> word
    ### @todo placehoder implementation, will need to be modified to read the expected asset from the signed args
    exec.get_buy_asset_argument
end


const ACTUAL_ASSET_OUT_LOCAL = 0
#! Inputs:  []
#! Outputs: [note_idx]
#!
#! Panics if:
@locals(4)
proc execute_swap() -> (u16)
    ### get amount out 
    exec.common::get_amount_out_argument
    ### get min amount out - from the signed args
    padw exec.get_expected_asset_from_signed_args exec.asset_utils::get_amount_c
    # => [min_amount_out, amount_out]
    ### check if min amount out is not met
    lt
    # => [is_min_amount_out_not_met]
    if.true
        ### min output amount not met - respwan the note as is
        exec.respawn::prepare_for_recreation_of_the_note_as_is
        exec.respawn::recreate_note
        # => [note_idx]
    else
        ### min output amount met - execute swap and respwan the note with updated assets
        ## execute swap-in
        exec.common::get_pool_0_reserve_with_slippage exec.common::get_pool_0_reserve exec.common::get_pool_0_liabilities
        # => [in_pool_liabilities, in_pool_reserve, in_pool_reserve_with_slippage]
        padw exec.get_sell_asset_argument exec.set_sell_asset
        # => [ASSET_IN, in_pool_liabilities, in_pool_reserve, in_pool_reserve_with_slippage]
        call.zoropool::receive_asset

    
        ## execute swap-out
        ## set buy asset amount to actual amount out
        padw exec.get_expected_asset_from_signed_args movup.3 drop
        # => [ suffix, prefix, cb]
        exec.common::get_amount_out_argument movdn.3
        # => [ACTUAL_ASSET_OUT] 
        exec.set_buy_asset dropw
        exec.common::get_pool_1_reserve_with_slippage exec.common::get_pool_1_reserve exec.common::get_pool_1_liabilities
        # => [out_pool_liabilities, out_pool_reserve, out_pool_reserve_with_slippage]
        padw mem_loadw_le.BUY_ASSET_POINTER
        # => [ACTUAL_ASSET_OUT, out_pool_liabilities, out_pool_reserve, out_pool_reserve_with_slippage]
        call.zoropool::remove_asset_from_pool

        exec.respawn::prepare_for_recreation_of_the_note_as_is
        # => [num_assets, num_storage_items, note_type, tag]
        ## drop num_assets, it will be replaced by the return of prepare_assets_for_recreation_of_the_note
        drop
        # => [num_storage_items, note_type, tag]
        exec.prepare_assets_for_recreation_of_the_note
        # => [totao_num_assets, num_storage_items, note_type, tag]

        exec.respawn::recreate_note
    # => [note_idx]
    end
end


const NUMBER_OF_ASSETS_LOCAL = 12
const ASSET_END_POINTER_LOCAL = 13
const LOOP_POINTER_0_LOCAL = 14
const BUY_TOKEN_PREVIOUSLY_IN_THE_NOTE_LOCAL = 15

const CURRENT_ASSET_KEY_LOCAL = 16
const CURRENT_ASSET_VALUE_LOCAL = 20
#! Inputs:  []
#! Outputs: [total_number_of_assets]
#!
#! Panics if:
#! - the number of assets is greater than the maximum number of assets.
@locals(24)
proc prepare_assets_for_recreation_of_the_note() -> (felt)
    exec.common::store_all_active_note_assets_to_output_assets_memory
    # => [num_assets, assets_ptr]
    dup loc_store.NUMBER_OF_ASSETS_LOCAL
    # => [num_assets, assets_ptr]
    ### update sell and buy assets in memory
    mul.ASSET_SIZE
    # => [assets_allocation_size, assets_ptr]
    dup.1 add
    # => [end_ptr, assets_ptr]
    # loop if the amount of assets is non-zero
    dup loc_store.ASSET_END_POINTER_LOCAL 
    # => [end_ptr, assets_ptr]
    dup.1 loc_store.LOOP_POINTER_0_LOCAL
    # => [end_ptr, assets_ptr]
    lt
    ### iterate over all output assets to find sell and buy assets
    # => [should_loop]
    while.true
        # => []
        #  pad the stack andload the pointer
        padw padw loc_load.LOOP_POINTER_0_LOCAL
        # => [ptr, pad(8)]
        # load the asset value
        add.ASSET_VALUE_MEMORY_OFFSET mem_loadw_le swapw
         # => [EMPTY_WORD, ASSET_VALUE]
        loc_load.LOOP_POINTER_0_LOCAL mem_loadw_le
        # => [ASSET_KEY, ASSET_VALUE]
        loc_storew_le.CURRENT_ASSET_KEY_LOCAL swapw loc_storew_le.CURRENT_ASSET_VALUE_LOCAL swapw
        # => [ASSET_KEY, ASSET_VALUE]
        ### is sell asset?
        exec.asset_utils::compress_asset
        # => [ASSET]
        padw mem_loadw_le.SELL_ASSET_POINTER
        # => [ASSET, SELL_ASSET_POINTER]
        exec.asset_utils::is_asset_the_same_c
        # => [is_same]
        if.true ### updating sell asset amount
            padw loc_loadw_le.CURRENT_ASSET_VALUE_LOCAL
            mem_load.SELL_ASSET_AMOUNT_POINTER
            # => [sold_amount, OLD_VALUE]
            # @todo consider safe sub
            sub
            # => [NEW_VLUE]
            loc_load.LOOP_POINTER_0_LOCAL add.ASSET_VALUE_MEMORY_OFFSET
            # => [sell_asset_value_output_memory_pointer, NEW_VALUE]
            mem_storew_le dropw
            # => []
        else 
            nop
        end
        ### is buy asset?
        padw loc_loadw_le.CURRENT_ASSET_VALUE_LOCAL padw loc_loadw_le.CURRENT_ASSET_KEY_LOCAL exec.asset_utils::compress_asset
        # => [ASSET]
        padw mem_loadw_le.BUY_ASSET_POINTER
        # => [ASSET, BUY_ASSET_POINTER]
        exec.asset_utils::is_asset_the_same_c
        # => [is_same]
        if.true ### updating buy asset amount
            padw loc_loadw_le.CURRENT_ASSET_VALUE_LOCAL
            mem_load.BUY_ASSET_AMOUNT_POINTER
            # => [bought_amount, OLD_VALUE]
            # @todo consider safe add
            add
            # => [NEW_VALUE]
            loc_load.LOOP_POINTER_0_LOCAL add.ASSET_VALUE_MEMORY_OFFSET
            # => [buy_asset_value_output_memory_pointer, NEW_VALUE]
            mem_storew_le dropw
            # => []
            push.1 loc_store.BUY_TOKEN_PREVIOUSLY_IN_THE_NOTE_LOCAL
        else
            nop
        end

                ### increment the pointer
        loc_load.LOOP_POINTER_0_LOCAL add.ASSET_SIZE dup loc_store.LOOP_POINTER_0_LOCAL
        # => [ptr']
        # continue looping if ptr != end_ptr
        loc_load.ASSET_END_POINTER_LOCAL lt
        # => [should_loop]
    end

    # add buy asset to note if it's not in the old note
    loc_load.BUY_TOKEN_PREVIOUSLY_IN_THE_NOTE_LOCAL not 
    ## => [is_buy_asset_new]
    if.true
        padw mem_loadw_le.BUY_ASSET_POINTER exec.asset_utils::expand_asset 
        # => [NEWLY_BOUGHT_ASSET_KEY, NEWLY_BOUGHT_ASSET_VALUE]
        ## append newly bought asset key to the output assets
        loc_load.LOOP_POINTER_0_LOCAL mem_storew_le dropw
        ## append newly bought asset value to the output assets
        loc_load.LOOP_POINTER_0_LOCAL add.ASSET_VALUE_MEMORY_OFFSET mem_storew_le dropw
        ## update number of assets (increment by 1 since buy asset is new)
        loc_load.NUMBER_OF_ASSETS_LOCAL add.1 loc_store.NUMBER_OF_ASSETS_LOCAL
    else
        nop
    end

    loc_load.NUMBER_OF_ASSETS_LOCAL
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
    push.DEFAULT_NUMBER_OF_STORAGE_ITEMS exec.common::store_storage_to_memory
    exec.common::store_all_assets_to_memory

    exec.common::has_arguments_from_advicemap
    if.true
        push.NUMBER_OF_ARGUMENT_WORDS exec.common::store_arbitrary_arguments_from_advicemap_to_memory
    else
        nop
    end

    #exec.store_args_to_memory

    # can active account consume the note
    exec.is_note_consumption_permitted

    if.true
        # we can safely consume the note since the active account is the target of the note
        exec.execute_swap
        # => [note_idx]
        drop

    else
        # checks if active account is sender and if reclaim is enabled
        exec.has_reclaim_been_initiated assert.err=ERR_ZTD_RECLAIM_NOT_INITIATED
        exec.reclaim::reclaim_note
        # => []
    end

    # => []
end








`;

const MASM_RECLAIM = `use miden::standards::wallets::basic->basic_wallet

use zoro_miden::note::common


const ERR_ZTD_RECLAIM_ACCT_IS_NOT_SENDER="failed to reclaim ZTD note because the reclaiming account is not the sender"


#! Helper procedure which adds the note assets to the sender account.
#!
#! Checks if ZTD reclaim is enabled and if true, if reclaim height has been reached.
#!
#! Inputs:  []
#! Outputs: []
#!
#! Panics if:
#! - the reclaim of the active note is disabled.
#! - the reclaim block height is not reached yet.
#! - the account attempting to reclaim the note is not the sender account.
proc reclaim_note()
    exec.common::is_active_account_beneficiary assert.err=ERR_ZTD_RECLAIM_ACCT_IS_NOT_SENDER
    # => []
    #exec.has_reclaim_been_initiated assert.err=ERR_ZTD_RECLAIM_NOT_INITIATED
    ## check if reclaim is initiat4ed

    # add note assets to account
    exec.basic_wallet::add_assets_to_account
    # => []
end












`;

const MASM_RESPAWN = `use miden::protocol::active_account
use miden::protocol::account_id
use miden::protocol::note
use miden::protocol::active_note
use miden::protocol::output_note
use miden::protocol::tx
use miden::protocol::asset
use miden::protocol::asset::ASSET_VALUE_MEMORY_OFFSET
use miden::protocol::asset::ASSET_SIZE
use miden::standards::wallets::basic->basic_wallet


use miden::core::sys

use zoro_miden::note::common

use common::AccountId
use common::bool
use common::DEFAULT_NUMBER_OF_STORAGE_ITEMS
use common::STORAGE_POINTER
use common::INPUT_ASSETS_POINTER
use common::OUTPUT_NOTE_STORAGE_START
use common::OUTPUT_NOTE_ASSETS_START

use common::OUTPUT_NOTE_ASSETS_END



##################################### NOTE RECREACTION LOGIC ##########################################
const NUMBER_OF_ASSETS_LOCAL = 0 + 12
const NUMBER_OF_STORAGE_ITEMS_LOCAL = 1 + 12
const RECREATED_NOTE_IDX_LOCAL = 2 + 12

#! Inputs:  [number_of_assets, note_type, tag]
#! Outputs: [note_idx]
#!
#! Panics if:
#! - the note is not valid
@locals(50)
proc recreate_note(number_of_assets: u16, number_of_storage_items: felt, note_type: u16, tag: felt) -> (u16)

    loc_store.NUMBER_OF_ASSETS_LOCAL loc_store.NUMBER_OF_STORAGE_ITEMS_LOCAL
    exec.active_note::get_script_root
    # => [SCRIPT_ROOT, note_type, tag]

    # Derive remainder serial: increment most significant element
    exec.active_note::get_serial_number
    # => [s0, s1, s2, s3, SCRIPT_ROOT, note_type, tag]
    
    # @todo use crate_serial from our library
    add.1
    # => [s0, s1, s2, s3+1, SCRIPT_ROOT, note_type, tag]

    # Build recipient from all note storage items ()
    loc_load.NUMBER_OF_STORAGE_ITEMS_LOCAL push.OUTPUT_NOTE_STORAGE_START
    # => [storage_ptr, num_storage_items, SERIAL_NUM', SCRIPT_ROOT, note_type, tag]

    ### will be renamed to in next release exec.note::compute_and_store_recipient
    exec.note::build_recipient
    # => [RECIPIENT, note_type, tag]

    movup.4 movup.5
    # => [tag, note_type, RECIPIENT]

    exec.output_note::create
    # => [note_idx]

    dup loc_store.RECREATED_NOTE_IDX_LOCAL
    # => [note_idx]
    loc_load.NUMBER_OF_ASSETS_LOCAL exec.move_all_assets_to_note

    #push.ATTACHMENT_SCHEME_NONE
    # => [attachment_scheme_none, [amt_payout, 0, 0, 0], note_idx]

    #exec.output_note::add_word_attachment
    # => []
    loc_load.RECREATED_NOTE_IDX_LOCAL
end

const NOTE_IDX_LOCAL = 0 + 24
const LOOP_POINTER_0_LOCAL = 1 + 24
const ASSET_END_POINTER_LOCAL = 2 + 24
#! Notice: assumes all assets are stored in memory from OUTPUT_NOTE_ASSETS_START
@locals(50)
proc move_all_assets_to_note(num_assets: u16, note_idx: u16)
    swap loc_store.NOTE_IDX_LOCAL push.OUTPUT_NOTE_ASSETS_START swap
    # => [num_assets, assets_ptr]
    mul.ASSET_SIZE 
    # => [assets_allocation_size, assets_ptr]
    dup.1 add
    # => [end_ptr, assets_ptr]
    dup loc_store.ASSET_END_POINTER_LOCAL 
    # => [end_ptr, assets_ptr]
    dup.1 loc_store.LOOP_POINTER_0_LOCAL
    # => [end_ptr, assets_ptr]
    # loop if the number of assets is non-zero
    lt
    # => [should_loop]
    while.true
        # => []
        #  pad the stack andload the pointer
        padw padw loc_load.LOOP_POINTER_0_LOCAL
        # => [ptr, pad(8)]
        # load the asset value
        add.ASSET_VALUE_MEMORY_OFFSET mem_loadw_le swapw
         # => [EMPTY_WORD, ASSET_VALUE]

        # load the asset key
        loc_load.LOOP_POINTER_0_LOCAL mem_loadw_le
        # => [ASSET_KEY, ASSET_VALUE]

        loc_load.NOTE_IDX_LOCAL movdn.8
        # => [ASSET_KEY, ASSET_VALUE, note_idx]
        exec.output_note::add_asset
        # => []

        ### increment the pointer
        loc_load.LOOP_POINTER_0_LOCAL add.ASSET_SIZE dup loc_store.LOOP_POINTER_0_LOCAL
        # => [ptr']
        # continue looping if ptr != end_ptr
        loc_load.ASSET_END_POINTER_LOCAL lt
        # => [should_loop]
    end

end

#! Inputs:  []
#! Outputs: [num_assets, num_storage_items, note_type, tag]
#!
#! Panics if:
#! - the number of assets is greater than the maximum number of assets.
#! - the number of storage items is greater than the maximum number of storage items.
#! @todo move to output note library
proc prepare_for_recreation_of_the_note_as_is() -> (felt, felt, u16, felt)
    exec.get_note_type_and_tag_from_active_note
    # => [note_type, tag]
    exec.common::store_all_active_note_storage_items_to_output_storage_memory swap drop
    # => [num_storage_items, note_type, tag]
    exec.common::store_all_active_note_assets_to_output_assets_memory swap drop
    # => [num_assets, num_storage_items, note_type, tag]
end




proc get_note_type_and_tag_from_active_note() -> (u16, felt)
    exec.active_note::get_metadata dupw
    # => [METADATA, METADATA]
    #exec.note::metadata_into_tag movdn.4
#pub proc metadata_into_tag
    drop drop swap drop
    # => [tag_element]
    # extract the lower 32 bits as the tag
    u32split swap drop
    # => [tag, METADATA]
    movdn.4
    # => [METADATA, tag]
    #exec.note::metadata_into_note_type
    # @todo use proc above in v15. now it will always be public
    dropw push.1
    # => [note_type, tag]
    exec.sys::truncate_stack
end
`;

const MASM_COMMON = `use miden::protocol::active_note
use miden::protocol::active_account
use miden::protocol::account_id
use miden::core::mem
use miden::core::sys
use miden::protocol::asset::ASSET_VALUE_MEMORY_OFFSET
use miden::protocol::asset::ASSET_SIZE

use zoro_miden::lib::asset_utils

# GENERIC CONSTANTS
const WORD_SIZE = 4

############################################# TYPES ###############################################
# =================================================================================================

pub type AccountId = u64
pub type bool = i1

###  TYPES END

################################### NOTE STORAGE LIBRARY ##########################################
# =================================================================================================

const STORAGE_POINTER = 32
const STORAGE_END     = STORAGE_WORD_3 + 63
const MAX_NUMBER_OF_STORAGE_WORDS = 16

const DEFAULT_NUMBER_OF_STORAGE_ITEMS = 12
const DEFAULT_STORAGE_END = STORAGE_POINTER + 11

const STORAGE_WORD_0 = STORAGE_POINTER
const STORAGE_WORD_1 = STORAGE_POINTER + 4              
const STORAGE_WORD_2 = STORAGE_POINTER + 8             
const STORAGE_WORD_3 = STORAGE_POINTER + 12        


const STORAGE_EXPECTED_ASSET_WORD = STORAGE_WORD_0      # EXPECTED_ASSET [asset_id_suffix, asset_id_prefix, cb, amount]
const STORAGE_METADATA_WORD = STORAGE_WORD_1            # METADATA  [deadline, p2id_tag, metadata_2, metadata_3]
const STORAGE_BENEFICIARY_WORD = STORAGE_WORD_2         # BENEFICIARY  [beneficiary_id_suffix, beneficiary_id_prefix, 0, 0]

## EXPECTED ASSET
const EXPECTED_ASSET_ID_SUFFIX = STORAGE_EXPECTED_ASSET_WORD
const EXPECTED_ASSET_ID_PREFIX = STORAGE_EXPECTED_ASSET_WORD + 1
const EXPECTED_ASSET_CB = STORAGE_EXPECTED_ASSET_WORD + 2
const EXPECTED_ASSET_AMOUNT = STORAGE_EXPECTED_ASSET_WORD + 3

## METADATA
const METADATA_DEADLINE = STORAGE_METADATA_WORD
const METADATA_P2ID_TAG = STORAGE_METADATA_WORD + 1
const METADATA_ITEM_2 = STORAGE_METADATA_WORD + 2
const METADATA_ITEM_3 = STORAGE_METADATA_WORD + 3

## BENEFICIARY
const BENEFICIARY_ID_SUFFIX = STORAGE_BENEFICIARY_WORD
const BENEFICIARY_ID_PREFIX = STORAGE_BENEFICIARY_WORD + 1
const BENEFICIARY_2_ID_SUFFIX = STORAGE_BENEFICIARY_WORD + 2  # default empty
const BENEFICIARY_2_ID_PREFIX = STORAGE_BENEFICIARY_WORD + 3  # default empty


const ERR_UNEXPECTED_NUMBER_OF_STORAGE_ITEMS = "unexpected number of storage items"

### SETTERS
proc store_storage_to_memory(expected_num_storage_items: u16)
    push.STORAGE_POINTER exec.active_note::get_storage
    # => [num_storage_items, storage_ptr, expected_num_storage_items]
    # make sure the number of storage items is equal to the expected number of storage items
    swap drop 
    # => [num_storage_items, expected_num_storage_items]
    eq assert.err=ERR_UNEXPECTED_NUMBER_OF_STORAGE_ITEMS
end


### GETTERS ###
#! Expected word padding
proc get_expected_asset() -> word
    mem_loadw_le.STORAGE_EXPECTED_ASSET_WORD
end

#! Expected word padding
proc get_metadata() -> word
    mem_loadw_le.STORAGE_METADATA_WORD
end

proc get_deadline() -> felt
    mem_load.METADATA_DEADLINE
end
proc get_p2id_tag() -> felt
    mem_load.METADATA_P2ID_TAG
end
proc get_metadata_item_2() -> felt
    mem_load.METADATA_ITEM_2
end
proc get_metadata_item_3() -> felt
    mem_load.METADATA_ITEM_3
end

proc get_beneficiary_id() -> AccountId
    mem_load.BENEFICIARY_ID_PREFIX
    mem_load.BENEFICIARY_ID_SUFFIX
end


#########  ACTIVE ACCOUNT UTILS  #########

#! Library: (Active) Account Utils
#! Inputs:  [AccountID]
#! Outputs: [bool]
#!
#! Panics if:
#! - the account_id is not valid.

proc is_active_account(account_id: AccountId) -> bool
    exec.active_account::get_id
    exec.account_id::is_equal
end

proc is_active_account_beneficiary() -> bool
    exec.active_account::get_id
    exec.get_beneficiary_id
    exec.account_id::is_equal
end




################################### NOTE ARGUMENTS LIBRARY ##########################################
# =================================================================================================

const ERR_MAX_NUMBER_OF_ARGUMENTS_EXCEEDED = "max number of arguments (32 words) exceeded"

const ARGUMENTS_POINTER = STORAGE_END + 17

const ARGUMENTS_END     = ARGUMENTS_POINTER + 127
const MAXNUMBER_OF_ARGUMENTS_WORDS = 32
const MAX_ARGUMENTS_MEMORY_ALLOCATION = MAXNUMBER_OF_ARGUMENTS_WORDS * 4 # 128

const ARGUMENTS_WORD_0 = ARGUMENTS_POINTER  
const ARGUMENTS_WORD_1 = ARGUMENTS_POINTER + 4      
const ARGUMENTS_WORD_2 = ARGUMENTS_POINTER + 8      
const ARGUMENTS_WORD_3 = ARGUMENTS_POINTER + 12  
const ARGUMENTS_WORD_4 = ARGUMENTS_POINTER + 16  


const AMOUNT_OUT = ARGUMENTS_WORD_0   
const LIABILITIES_0 = ARGUMENTS_WORD_0 + 1  
const RESERVE_0 = ARGUMENTS_WORD_0 + 2
const RESERVE_WITH_SLIPPAGE_0 = ARGUMENTS_WORD_0 + 3

const EMPTY_ARGUMENT_1 = ARGUMENTS_WORD_1   # 0x0040
const LIABILITIES_1 = ARGUMENTS_WORD_1 + 1  # 0x0041
const RESERVE_1 = ARGUMENTS_WORD_1 + 2  # 0x0042
const RESERVE_WITH_SLIPPAGE_1 = ARGUMENTS_WORD_1 + 3  # 0x0043


# ====================================================
proc store_arguments_from_stack_to_memory
    mem_storew_le.ARGUMENTS_WORD_0
    dropw
end


proc store_arguments_from_advicemap_to_memory
    exec.active_note::get_serial_number
    adv.push_mapval dropw
    push.ARGUMENTS_POINTER push.2 #number_of words
    # => [number_of_words, arguments_ptr]
    exec.mem::pipe_words_to_memory
    # => [R0, R1, C, write_ptr']
    dropw dropw dropw drop
end

proc store_arbitrary_arguments_from_advicemap_to_memory(num_words: u16)
    dup push.MAXNUMBER_OF_ARGUMENTS_WORDS lte assert.err=ERR_MAX_NUMBER_OF_ARGUMENTS_EXCEEDED
    # => [num_words]
    exec.active_note::get_serial_number
    # => [NOTE_SERIAL_NUMBER, num_words]
    adv.push_mapval dropw
    # =>[num_words]
    push.ARGUMENTS_POINTER swap #number_of words
    # => [number_of_words, arguments_ptr]
    exec.mem::pipe_words_to_memory
    # => [R0, R1, C, write_ptr']
    dropw dropw dropw drop
end



proc has_arguments_from_advicemap() -> bool
    exec.active_note::get_serial_number
    adv.has_mapkey
    adv_push.1
end


### GETTERS ###
proc get_amount_out_argument() -> felt
    mem_load.AMOUNT_OUT
end

#! Returns POOL 0 STATE, expexts padding
proc get_pool_0_state() -> (felt, felt, felt)
    mem_loadw_le.ARGUMENTS_WORD_0
    # => [amount_out, liabilities_0, reserve_0, reserve_with_slippage_0]
    drop
    # => [liabilities_0, reserve_0, reserve_with_slippage_0]
end
proc get_pool_0_liabilities() -> felt
    mem_load.LIABILITIES_0
end
proc get_pool_0_reserve() -> felt
    mem_load.RESERVE_0
end
proc get_pool_0_reserve_with_slippage() -> felt
    mem_load.RESERVE_WITH_SLIPPAGE_0
end

#! Returns POOL 0 STATE, expexts padding
proc get_pool_1_state() -> (felt, felt, felt)
    mem_loadw_le.ARGUMENTS_WORD_1
    # => [amount_out, liabilities_1, reserve_1, reserve_with_slippage_1]
    drop
    # => [liabilities_1, reserve_1, reserve_with_slippage_1]
end
proc get_pool_1_liabilities() -> felt
    mem_load.LIABILITIES_1
end
proc get_pool_1_reserve() -> felt
    mem_load.RESERVE_1
end
proc get_pool_1_reserve_with_slippage() -> felt
    mem_load.RESERVE_WITH_SLIPPAGE_1
end

proc get_argument_word_by_index(word_index: u16, word_padding: word) -> word
    # => [word_index, pad(4)]
    mul.WORD_SIZE add.ARGUMENTS_POINTER
    # => [word_ptr, pad(4)]
    mem_loadw_le
end




###################################### NOTE ASSETS LIBRARY ##########################################
# =================================================================================================

const ERR_WRONG_NUMBER_OF_ASSETS="unexpected number of note assets"

const INPUT_ASSETS_POINTER = ARGUMENTS_END + 17
const MAX_NUMBER_OF_NOTE_ASSETS = 32
const INPUT_ASSETS_MEMORY_ALLOCATION = MAX_NUMBER_OF_NOTE_ASSETS * ASSET_SIZE   # 256
const INPUT_ASSETS_END = INPUT_ASSETS_POINTER + 255

const INPUT_ASSET_START = INPUT_ASSETS_POINTER
const INPUT_ASSET_KEY = INPUT_ASSET_START
const INPUT_ASSET_VALUE = INPUT_ASSET_KEY + 4
const INPUT_ASSET_END = INPUT_ASSET_VALUE + 3


#! Will write to INPUT_ASSET_KEY and INPUT_ASSET_VALUE if there is exactly 1 asset attached to the note
#!
#! Inputs: []
#! Outputs: []
#!
#! Panics is there is more than one asset in the active note.
#!
proc store_asset_to_memory
    push.INPUT_ASSET_KEY exec.active_note::get_assets assert.err=ERR_WRONG_NUMBER_OF_ASSETS
    drop
end


proc store_all_assets_to_memory() -> (felt, felt)
    push.INPUT_ASSETS_POINTER exec.active_note::get_assets
    # => [num_assets, assets_ptr]
    # make sure the number of assets is less than the maximum number of input assets
    dup push.MAX_NUMBER_OF_NOTE_ASSETS lte assert.err=ERR_WRONG_NUMBER_OF_ASSETS
    # => [num_assets, assets_ptr]
    exec.sys::truncate_stack
end


### GETTERS ###
# @todo rename and remove padding
# Needs padw
proc get_input_asset_key(_padding_word: word) -> word
   mem_loadw_le.INPUT_ASSET_KEY
end

# Needs padw
proc get_input_asset_value(_padding_word: word) -> word 
   mem_loadw_le.INPUT_ASSET_VALUE
end

# Gets the stored input asset in one word
# Needs padw
proc get_input_asset(_padding_word: word) -> word
    exec.get_input_asset_value padw exec.get_input_asset_key
    # => [ASSET_KEY, ASSET_VALUE]
    exec.asset_utils::compress_asset
    # => [ASSET]
end

################################### OUTPUT NOTE LIBRARY ##########################################
# =================================================================================================

const OUTPUT_NOTE_START = INPUT_ASSETS_END + 17

const OUTPUT_NOTE_STORAGE_START = OUTPUT_NOTE_START
## reminder MAX_NUMBER_OF_STORAGE_WORDS  = 16
const OUTPUT_NOTE_STORAGE_ALLOCATION = MAX_NUMBER_OF_STORAGE_WORDS * 4 # 64
const OUTPUT_NOTE_STORAGE_END = OUTPUT_NOTE_STORAGE_START + ( OUTPUT_NOTE_STORAGE_ALLOCATION - 1) # + 63

const OUTPUT_NOTE_STORAGE_WORD_0 = OUTPUT_NOTE_STORAGE_START

const OUTPUT_NOTE_STORAGE_BENEFICIARY_WORD = OUTPUT_NOTE_STORAGE_START

const OUTPUT_ASSET_TARGET_PREFIX = OUTPUT_NOTE_ASSETS_START
const OUTPUT_ASSET_TARGET_SUFFIX = OUTPUT_NOTE_ASSETS_START + 1


const OUTPUT_NOTE_ASSETS_START = OUTPUT_NOTE_STORAGE_END + 17
## reminder MAX_NUMBER_OF_NOTE_ASSETS = 32
const OUTPUT_NOTE_ASSETS_MEMORY_ALLOCATION = MAX_NUMBER_OF_NOTE_ASSETS * ASSET_SIZE   # 256
const OUTPUT_NOTE_ASSETS_END = OUTPUT_NOTE_ASSETS_START + 255


const OUTPUT_ASSET_KEY = OUTPUT_NOTE_ASSETS_START + 4
const OUTPUT_ASSET_VALUE = OUTPUT_ASSET_KEY + 4
const OUTPUT_ASSET_END = OUTPUT_ASSET_VALUE + 4

proc set_output_asset(key: word, value: word)
    # => [ASSET_KEY, ASSET_VALUE]
    mem_storew_be.OUTPUT_ASSET_KEY dropw mem_storew_be.OUTPUT_ASSET_VALUE dropw
    # => []
end

proc set_output_asset_to_input_asset
    padw padw mem_loadw_be.INPUT_ASSET_VALUE mem_loadw_be.INPUT_ASSET_KEY
    # => [ASSET_KEY, ASSET_VALUE]
    mem_storew_be.OUTPUT_ASSET_KEY mem_storew_be.OUTPUT_ASSET_VALUE
    # => []
end

proc get_output_asset_key_pointer() -> felt
   push.OUTPUT_ASSET_KEY
end

proc get_output_asset_target_pointer() -> felt
   push.OUTPUT_ASSET_TARGET_PREFIX
end

proc get_output_asset_key() -> word
   padw mem_loadw_be.OUTPUT_ASSET_KEY 
end

proc get_output_asset_value() -> word
   padw mem_loadw_be.OUTPUT_ASSET_VALUE
end

#! Stores beneficiary AccountId to memory for creating output notes
#!
#! Inputs: []_
#! Outputs: []
#!
proc set_beneficiary_as_output_note_target
    exec.get_beneficiary_id
    # [suffix, prefix]
    mem_store.OUTPUT_ASSET_TARGET_PREFIX mem_store.OUTPUT_ASSET_TARGET_SUFFIX
    # []
end

#! Stores creator AccountId to memory for creating output notes
#!
#! Inputs: []
#! Outputs: []
#!
proc set_sender_as_output_note_target
    exec.active_note::get_sender
    # [prefix, suffix]
    mem_store.OUTPUT_ASSET_TARGET_PREFIX drop mem_store.OUTPUT_ASSET_TARGET_SUFFIX drop
    # []
end


#! Caution: targeted memory location is not checked for emptiness
#! and will overwrite existing data
proc store_all_active_note_assets_to_output_assets_memory() -> (felt, felt)
    push.OUTPUT_NOTE_ASSETS_START exec.active_note::get_assets
    # => [num_assets, assets_ptr]
    # make sure the number of assets is less than the maximum number of input assets
    dup push.MAX_NUMBER_OF_NOTE_ASSETS lte assert.err=ERR_WRONG_NUMBER_OF_ASSETS
    # => [num_assets, assets_ptr]
    exec.sys::truncate_stack
end

proc store_all_active_note_storage_items_to_output_storage_memory() -> (felt, felt)
    push.OUTPUT_NOTE_STORAGE_START exec.active_note::get_storage
    # => [num_storage_items, storage_ptr]
    exec.sys::truncate_stack
end




########################################### CONSTANTS #############################################
# =================================================================================================

const FREE_MEMORY_POINTER = OUTPUT_NOTE_ASSETS_END + 129

`;

const MASM_ASSET_UTILS = `use miden::protocol::asset
use miden::protocol::account_id
use miden::core::sys

#! Inputs: [ASSET] = [asset_account_suffix, asset_account_prefix, callback_enabled, amount]
#! Outputs: [ASSET_KEY, ASSET_VALUE]
pub proc expand_asset(asset: word)
    movup.2
    # => [cb_on, suffix, prefix, amount]
    exec.asset::create_fungible_asset
    # => [ASSET_KEY, ASSET_VALUE]
    exec.sys::truncate_stack
end

#! Inputs: [ASSET_KEY, ASSET_VALUE]
#! Outputs: [ASSET] = [id_suffix, id_prefix, callback_enabled, amount]
@locals(1)
pub proc compress_asset(asset_key: word, asset_value: word) -> (word)
    # loc.0: faucet_id_suffix
    exec.asset::key_to_faucet_id
    # => [fauect_id_suffix, faucet_id_prefix, ASSET_KEY, ASSET_VAL]
    loc_store.0 drop
    # => [ASSET_KEY, ASSET_VAL]
    drop drop 
    # => [faucet_id_suffix << 8 | cb_on, faucet_id_prefix, ASSET_VAL]
    ### are callbacks enabled? true if 
    loc_load.0
    # => [fauect_id_suffix, faucet_id_suffix << 8 | cb_on, faucet_id_prefix, ASSET_VAL]
    neq
    # => [cb_on, faucet_id_prefix, ASSET_VAL]
    swap
    # => [prefix, cb_on, value, 0, 0, 0]
    loc_load.0  
    # => [suffix, prefix, cb_on, value, 0, 0, 0]
   
    movup.4 drop movup.4 drop movup.4 drop
end


proc is_asset_the_same_c(asset_0: word, asset_1: word) -> i1
    ### compare callback flags
    movup.2 movup.6 eq if.true
        # => [asset_0_suffix, asset_0_prefix, asset_0_value, asset_1_suffix, asset_1_prefix, asset_1_value]
        ### compare faucet ids
        movup.2 drop 
        exec.account_id::is_equal
        # => [is_equal, asset_1_value]
        swap drop
        # => [is_equal]
    else # callbacks are different
        # => [asset_0_suffix, asset_0_prefix, asset_0_value, asset_1_suffix, asset_1_prefix, asset_1_value]
        dropw drop drop
        push.0
    end
end


# AMOUNT
# =================================================================================================
proc has_amount_c(asset: word) -> bool
    drop drop drop gt.0
end

proc get_amount_c(asset: word) -> felt
    drop drop drop
end

`;

const MASM_MATH = `use miden::core::math::u64
use miden::core::sys

const ERR_UNDERFLOW = "Underflow"
const ERR_OVERFLOW = "Overflow"


const U32_MAX = 4294967295
const FELT_MAX = 0xFFFFFFFF00000000
const U32_BOUND = 0x100000000


########## math 
@locals(4)
pub proc sqrt_u32(n: u32) -> u32    # floor(sqrt(n)) via bit-by-bit construction.
    # loc.0: n  loc.1: result loc.2: bit loc.3: tmp
    loc_store.0  # save n
    push.0 loc_store.1 # result starts as 0
    push.0x40000000 loc_store.2 # bit starts as 1<<30
    push.0 loc_store.3 # tmp starts as 0

    repeat.16
        loc_load.1 loc_load.2 u32wrapping_add loc_store.3 # tmp = result + bit

        loc_load.0 loc_load.3 u32gte # if n >= tmp
        if.true
            loc_load.0 loc_load.3 u32wrapping_sub loc_store.0 # n = n - tmp
            loc_load.1 u32shr.1 loc_load.2 u32wrapping_add loc_store.1 # result = (result >> 1) + bit
        else
            loc_load.1 u32shr.1 loc_store.1 # result = result >> 1
        end
        loc_load.2 u32shr.2 loc_store.2 # bit = bit >> 2
    end

    loc_load.1
    exec.sys::truncate_stack
end


@locals(8)
pub proc sqrt(n: felt) -> felt
    # floor(sqrt(n)) via bit-by-bit construction.
    # For any u32 candidate c, c^2 < field prime p, so felt mul is exact.
    #
    # loc.0: n_hi   loc.1: n_lo   loc.2: result_hi     loc.3: result_lo
    # loc.4: bit_hi loc.5: bit_lo loc.6: tmp_hi loc.7: tmp_lo
    u32split loc_store.0 loc_store.1
    push.0.0 loc_store.2 loc_store.3# result starts as 0
    push.0x4000000000000000  u32split loc_store.4 loc_store.5  # bit starts as 1<<62
    push.0.0 loc_store.6 loc_store.7 # tmp starts as 0

    repeat.32
        ###  tmp = result + bit
        loc_load.3 loc_load.2
        # => [res_hi, res_lo]
        loc_load.5 loc_load.4
        # => [bit_hi, bit_lo, res_hi, res_lo]
        exec.u64::wrapping_add loc_store.6 loc_store.7

        ###  compare n >= result + bit   (n >= tmp)
        loc_load.1 loc_load.0
        # => [n_hi, n_lo]
        loc_load.7 loc_load.6
        # => [tmp_hi, tmp_lo, n_hi, n_lo]
        exec.u64::gte
        if.true
            ### n = n - (result + bit)  
            ### n = n - tmp
            loc_load.1 loc_load.0
            # => [n_hi, n_lo]
            loc_load.7 loc_load.6
            # => [tmp_hi, tmp_lo, n_hi, n_lo]
            exec.u64::wrapping_sub loc_store.0 loc_store.1
            
            ### result = result + bit
            loc_load.5 loc_load.4
            # => [bit_hi, bit_lo]
            loc_load.3 loc_load.2 push.1 exec.u64::shr
            # => [res_hi, res_lo, bit_hi, bit_lo]
            exec.u64::wrapping_add loc_store.2 loc_store.3

        else
            ### result = result >> 1
            loc_load.3 loc_load.2 push.1 exec.u64::shr loc_store.2 loc_store.3
        
        end
       
        ### bit = bit >> 2
        loc_load.5 loc_load.4
        # => [bit_hi, bit_lo]
        push.2 exec.u64::shr loc_store.4 loc_store.5
       
    end
    ### return result
    loc_load.3 loc_load.2
    exec.safe_cast_u64_into_felt
    
    # => [result]
    exec.sys::truncate_stack
end

@locals(3)
pub proc safe_cast_u64_into_felt(a: u64) -> felt
    ### loc.0: a_hi 
    ### loc.1: a_hi_scaled
    ### loc.2: res
    # => [a_hi, a_lo]
    loc_store.0 loc_load.0
    mul.U32_BOUND loc_store.1  
    loc_load.1 loc_load.0 gte assert.err=ERR_OVERFLOW
    # => [a_lo]
    loc_load.1
    # => [a_hi_scaled, a_lo]
    add loc_store.2
    ### if res < a_hi_scaled  => overflow
    loc_load.2 loc_load.1 
    # => [a_hi_scaled, res]
    gte assert.err=ERR_OVERFLOW
    loc_load.2
end



@locals(2)
pub proc safe_sub(b: felt, a: felt) -> felt
    # loc.0: a
    # loc.1: res
    swap loc_store.0
    loc_load.0 swap
    sub loc_store.1
    loc_load.1 loc_load.0 
    # [a, res]
    lte assert.err=ERR_UNDERFLOW
    loc_load.1
end

@locals(2)
pub proc safe_add(b: felt, a: felt) -> felt
    # loc.0: b
    # loc.1: res
    loc_store.0
    loc_load.0
    add loc_store.1
    loc_load.1 loc_load.0 
    # [b, res]
    gte assert.err=ERR_OVERFLOW
    loc_load.1
end


#! retuns 0 if equal, 1 if felt_1 smaller, 2 if felt_1 bigger
@locals(2)
pub proc compare_felts(felt_0: felt, felt_1: felt) -> u8
    # loc.0: felt_0
    # loc.1: felt_1
    loc_store.0 loc_store.1
    # => []
    loc_load.1 u32split loc_load.0 u32split exec.u64::lt
    # => [is_felt_0_smaller ]
    if.true # felt_1 smaller
        push.1
    else # if felt_1 is bigger
        loc_load.1 u32split loc_load.0 u32split exec.u64::gt
        # => [is_felt_0_bigger ]
        if.true # felt_0 bigger
            push.2
        else # felt_0 and felt_1 are equal
            push.0
        end
    end

end
`;

const MASM_OUTPUT_NOTE_UTILS = `use miden::protocol::note
use miden::protocol::active_note
use miden::protocol::output_note

use zoro_miden::note::common
use common::STORAGE_BENEFICIARY_WORD

# CONSTANTS
# =================================================================================================
const PUBLIC_NOTE=1

# input: [SERIAL_NUM,...]
# ouput: [P2ID_SERIAL_NUM, ...]
proc increment_serial_num
    add.1
end

#! Creates a P2ID note to creator
#!
#! Inputs: [AccountId]
#! Outputs: [note_idx]
#!
proc create_p2id_output_note
    # tag(1) + note_type(1) + RECIPIENT(4) + pad(10) = 16
    padw padw push.0.0
    # => [pad(10)]
    padw exec.get_p2id_script_hash
    # => [P2ID_SCRIPT_HASH, pad(8)]
    exec.active_note::get_serial_number
    # => [THIS_SERIAL_NUM, P2ID_SCRIPT_HASH, pad(8)]
    exec.increment_serial_num
    # => [P2ID_SERIAL_NUM, P2ID_SCRIPT_HASH, pad(8)]
    push.2 exec.common::get_output_asset_target_pointer
    ## => [inputs_ptr, number_of_inputs, P2ID_SERIAL_NUM, P2ID_SCRIPT_HASH]
    exec.note::build_recipient
    # => [P2ID_RECIPIENT, pad(8)]
    push.PUBLIC_NOTE
    # => [note_type, P2ID_RECIPIENT, pad(8)]
    exec.common::get_p2id_tag
    # => [tag, note_type, P2ID_RECIPIENT, pad(8)]
    call.output_note::create
    # => [note_idx, pad(15)]
end

#! Returns the active note as a p2id back to the sender
#!
#! Inputs: []
#! Outputs: []
#!
proc create_p2id_from_memory
    exec.create_p2id_output_note
    # => [note_idx]
    exec.common::get_output_asset_value exec.common::get_output_asset_key
    # => [ASSET_KEY, ASSET_VALUE, note_idx]
    exec.output_note::add_asset drop
    # => []
end

#! Returns the active note as a p2id back to the sender
#!
#! Inputs: []
#! Outputs: [note_idx]
#!
proc create_p2id_bounce_to_sender
    exec.common::set_sender_as_output_note_target
    # => []
    exec.create_p2id_from_memory
    # => []
end

#! Returns the active note as a p2id back to the sender
#! Asset should be set at this point.
#!
#! Inputs: [suffix, prefix]
#! Outputs: []
#!
proc create_p2id_beneficiary_note
    exec.common::set_beneficiary_as_output_note_target
    # => []
    exec.create_p2id_from_memory
    # => []
end

proc get_p2id_script_hash
    # P2ID script root from miden-standards v0.14 StandardNote::P2ID.script_root()
    push.3672480923625915098.9159872301314598941.4201800931930002347.17479343943140556328
end

`;

const MASM_STORAGE_UTILS = `use miden::protocol::active_account
use miden::protocol::native_account
use miden::core::sys

use zoro_miden::lib::math


@locals(3)
pub proc add_to_storage_item(slot_id_prefix: felt, slot_id_suffix: felt, increment_by: felt) -> felt
    # loc.0: slot_id_prefix
    # loc.1: slot_id_suffix
    # loc.2: new_value
    loc_store.0 loc_store.1
    # => [increment_by]
    loc_load.1 loc_load.0 exec.active_account::get_item
    movdn.3 drop drop drop
    # => [current_value, increment_by]
    exec.math::safe_add
    # => [new_value]
    loc_store.2
    ### get current value
    push.0.0.0 loc_load.2 
    # => [NEW_VALUE]
    loc_load.1 loc_load.0 exec.native_account::set_item
    dropw
    # => []
    loc_load.2
    # => [new_value]
    exec.sys::truncate_stack
end

@locals(3)
pub proc sub_from_storage_item(slot_id_prefix: felt, slot_id_suffix: felt, decrement_by: felt) -> felt
    # loc.0: slot_id_prefix
    # loc.1: slot_id_suffix
    # loc.2: new_value
    loc_store.0 loc_store.1
    # => [sub_by]
    loc_load.1 loc_load.0 exec.active_account::get_item
    movdn.3 drop drop drop
    # => [current_value, sub_by]
    swap
    exec.math::safe_sub
    # => [new_value]
    loc_store.2
    ### get current value
    push.0.0.0 loc_load.2 
    # => [NEW_VALUE]
    loc_load.1 loc_load.0 exec.native_account::set_item
    dropw
    # => []
    loc_load.2
    # => [new_value]
    exec.sys::truncate_stack
end




#! Atomically increments a storage map entry: map[KEY] += VALUE.
#! Reads the current value via get_map_item, adds VALUE, writes back via set_map_item.
#!
#! Inputs: [slot_id_prefix, slot_id_suffix, KEY, VALUE]
#! Outputs: []
@locals(9)
pub proc sub_from_map_item (slot_id_prefix: felt, slot_id_suffix: felt, key: word, sub_by: felt) -> felt
    # loc.0: slot_id_prefix
    # loc.1: slot_id_suffix
    # loc.4-7: key
    # loc.8: sub_by
    ### save inputs 
    loc_store.0 loc_store.1 loc_storew_be.4 movup.4 loc_store.8
    # => [KEY]
    loc_load.1 loc_load.0 
    # => [slot_id_prefix, slot_id_suffix, KEY]
    exec.active_account::get_map_item
    movdn.3 drop drop drop
    # => [old_value]
    loc_load.8
    # => [sub_by,old_value]
    exec.math::safe_sub
    # => [new_value]
    loc_store.8

    ### set
    loc_load.8 padw loc_loadw_be.4 loc_load.1 loc_load.0 exec.set_map_item
    exec.sys::truncate_stack
    # => [old_value]
end

@locals(9)
pub proc add_to_map_item #(slot_id_prefix: felt, slot_id_suffix: felt, key: Word, increment_by: felt) -> felt
    # loc.0: slot_id_prefix
    # loc.1: slot_id_suffix
    # loc.4-7: key
    # loc.8: new_value
    ### save inputs 
    loc_store.0 loc_store.1 loc_storew_be.4 movup.4 loc_store.8
    # => [KEY]
    loc_load.1 loc_load.0 
    # => [slot_id_prefix, slot_id_suffix, KEY]
    exec.active_account::get_map_item
    movdn.3 drop drop drop
    # => [old_value]
    loc_load.8
    # => [old_value]
    exec.math::safe_add
    # => [new_value]
    loc_store.8

    ### set
    loc_load.8 padw loc_loadw_be.4 loc_load.1 loc_load.0 exec.set_map_item
    exec.sys::truncate_stack
    # => [old_value]
end


@locals(9)
pub proc set_map_item #(slot_id_prefix: felt, slot_id_suffix: felt, key: Word, value: felt) -> felt
    # loc.0: slot_id_prefix
    # loc.1: slot_id_suffix
    # loc.4-7: key
    # loc.8: value
    loc_store.0 loc_store.1 loc_storew_be.4 dropw loc_store.8
    ### fill out value with 0 to full word
    push.0.0.0 loc_load.8
    ### load slot id and key
    padw loc_loadw_be.4 loc_load.1 loc_load.0
    exec.native_account::set_map_item 
    ### remove trailing zeros
    dropw
    loc_load.8
end
`;

const MASM_ZOROPOOL = `use miden::protocol::active_account
use miden::protocol::native_account
use miden::protocol::output_note
use miden::protocol::asset
use miden::protocol::account_id
use miden::core::sys

use zoro_miden::lib::asset_utils::expand_asset
use zoro_miden::lib::storage_utils


#! CONSTANTS
const MAX_COVERAGE_RATIO = 0x0002 # 200%


#! ERRORS
const ERR_MAX_COVERAGE_RATIO_EXCEEDED ="Max coverage ratio exceeded"
const ERR_RESERVE_WITH_SLIPPAGE_EXCEEDS_ASSET_BALANCE ="Reserve with slippage exceeds asset balance"
const ERR_RESERVE_EXCEEDS_RESERVE_WITH_SLIPPAGE ="Reserve exceeds reserve with slippage"
const ERR_LP_WITHDRAW_AMOUNT_EXCEEDS_USER_LP_SHARES ="LP withdrawal amount exceeds user LP shares"


#! MEM STRUCTURE
#! DYNAMIC PROC ADDRESS
const DYNAMIC_PROC_ADDR = 0x0004


const DEPOSIT_ASSET_LOC = 0x00A0
const DEPOSIT_KEY_LOC = 0x00A4
const WITHDRAW_KEY_LOC = 0x00A4

const LP_SHARES_LOC = 0x00AC
const LP_SHARES_AMOUNT_ADDR = LP_SHARES_LOC

const HELPER_SLOT_ID_PREFIX_LOC = 0x00B0
const HELPER_SLOT_ID_SUFFIX_LOC = 0x00B1


#! STORAGE STRUCTURE
#! SINGLE ASSET
#! pool state: [liabilities, reserve, reserve_with_slippage, 0]
#! fees: [swap_fee, backstop_fee, protocol_fee, 0 ]
#! curve: c, beta
const ASSETS_MAPPING_SLOT = word("zoroswap::assets")
const POOL_STATE_MAPPING_SLOT = word("zoroswap::pool_state")

const USER_DEPOSITS_MAPPING_SLOT = word("zoroswap::user_deposits")


const POOL_CURVE_MAPPING_SLOT = word("zoroswap::pool_curve")
const POOL_FEES_MAPPING_SLOT = word("zoroswap::fees")


#! INDEXES
const LIABILITIES_INDEX = 0x0000
const RESERVE_INDEX = 0x0001
const RESERVE_WITH_SLIPPAGE_INDEX = 0x0002

const SWAP_FEE_INDEX = 0x0000
const BACKSTOP_FEE_INDEX = 0x0001
const PROTOCOL_FEE_INDEX = 0x0002

const C_INDEX = 0x0000
const BETA_INDEX = 0x0001

#! Sets POOL STATE
#!
#! Inputs: [ASSET, liabilities, reserve, reserve_with_slippage]
#! Outputs: []
#!
#! TODO: compare reserve with slippage with actual asset balances
@locals(4)
pub proc set_pool_state
    # loc.0-3: ASSET
    loc_storew_be.0
    # =>[ASSET, liabilities, reserve, reserve_with_slippage, 0]

    # ensure reserve never > reserve_with_slippage
    dup.5
    # =>[reserve, ASSET, liabilities, reserve, reserve_with_slippage, 0, ASSET]
    dup.7
    # => [reserve_with_slippage, reserve, ASSET, liabilities, reserve, reserve_with_slippage, 0, ASSET]
    lte assert.err=ERR_RESERVE_EXCEEDS_RESERVE_WITH_SLIPPAGE
    ## => [ASSET, liabilities, reserve, reserve_with_slippage, 0, ASSET]

    # ensure reserves <= max_coverage_ratio * liabilities
    dup.6 dup.5 mul.MAX_COVERAGE_RATIO
    # => [liablities * max_coverage_ratio, reserve_with_slippage, ASSET, liabilities, reserve, reserve_with_slippage, 0, ASSET]
    lte assert.err=ERR_MAX_COVERAGE_RATIO_EXCEEDED
    ## => [ASSET, liabilities, reserve, reserve_with_slippage, 0, ASSET]

    # => [ASSET, liabilities, reserve, reserve_with_slippage, 0, ASSET]

    exec.address_from_asset
    exec.active_account::get_balance
    # => [asset_balance, liabilities, reserve, reserve_with_slippage, 0, ASSET]

    dup.3 swap
    # => [asset_balance, reserve_with_slippage, pool_state_loc, liabilities, reserve, reserve_with_slippage, 0, ASSET]
    lte assert.err=ERR_RESERVE_WITH_SLIPPAGE_EXCEEDS_ASSET_BALANCE
    # => [liabilities, reserve, reserve_with_slippage, 0, ASSET]
    # => [ POOL_STATE, ASSET]
    #swapw
    padw loc_loadw_be.0
    # => [ ASSET, POOL_STATE]
    #reversew drop drop push.0.0
    exec.address_word_from_asset

    # => [asset_faucet_id_prefix, asset_faucet_id_suffix, 0, 0, POOL_STATE]
    # => [POOL_KEY, POOL_STATE]
    push.POOL_STATE_MAPPING_SLOT[0..2]
    exec.native_account::set_map_item

    dropw
    # => []
end

pub proc set_pool0_state
    #push.POOL0_STATE_ADDR
    push.0.0.0.0 # asset index
    # => [ASSET_0_INDEX, liabilities, reserve, reserve_with_slippage, 0]
    # => [ 0,0,0,0, liabilities, reserve, reserve_with_slippage, 0]
    push.ASSETS_MAPPING_SLOT[0..2]
    exec.active_account::get_map_item

    exec.set_pool_state

end


pub proc set_pool1_state
    push.1.0.0.0
    push.ASSETS_MAPPING_SLOT[0..2]
    exec.active_account::get_map_item

    exec.set_pool_state

end


#! Returns POOL STATE
#!
#! Inputs: [0, 0, 0, 0]
#! Outputs: [liabilities, reserve, reserve_with_slippage, 0]
#!
pub proc get_pool0_state
    push.0 # pool index
    call.get_pool_asset
    # => [faucet_prefix, faucet_suffix, 0, 0, ...] (call frame, KEY = first 4 felts after slot)
    push.POOL_STATE_MAPPING_SLOT[0..2]
    exec.active_account::get_map_item
    # => [liabilities, reserve, reserve_with_slippage, 0]
end
pub proc get_pool1_state
    push.1 # pool index
    call.get_pool_asset
    # => [faucet_prefix, faucet_suffix, 0, 0, ...] (call frame)
    push.POOL_STATE_MAPPING_SLOT[0..2]
    exec.active_account::get_map_item
    # => [liabilities, reserve, reserve_with_slippage, 0]
end

#! Returns POOL ASSET ID
#!
#! Inputs: [pool_index]
#! Outputs: [asset_id_prefix, asset_id_suffix]
#!
pub proc get_pool_asset
    # fill in the index to a word to server as the mapping key
    push.0.0.0
    # => [POOL_IMDEX]
    push.ASSETS_MAPPING_SLOT[0..2]
    exec.active_account::get_map_item
    swap.2 drop
    swap.2 drop
end

#! Returns POOL FEES
#!
#! Inputs: [0, 0, 0, index]
#! Outputs: [swap_fee, backstop_fee, protocol_fee, 0]
#!
#export.get_pool0_fees
#    push.POOL0_FEES_ADDR
#    # => [pool0_fees_addr]
#
#    exec.active_account::get_item
#    # => [swap_fee, backstop_fee, protocol_fee, 0]
#    swapw dropw
#end
#export.get_pool1_fees
#    push.POOL1_FEES_ADDR
#    # => [pool1_fees_addr]
#
#    exec.active_account::get_item
#    # => [swap_fee, backstop_fee, protocol_fee, 0]
#    swapw dropw
#end
pub proc get_pool_fees
    push.0.0.0
    push.POOL_FEES_MAPPING_SLOT[0..2]
    exec.active_account::get_map_item
end


#! Returns POOL CURVE
#!
#! Inputs: [0, 0, 0, 0]
#! Outputs: [c, beta, 0, 0]
#!
pub proc get_pool_curve
    push.0.0.0
    push.POOL_CURVE_MAPPING_SLOT[0..2]
    exec.active_account::get_map_item
    swap.2 drop
    swap.2 drop
end

# WALLET FUNCTIONS

#! Adds the provided asset to the active account.
#!
#! Inputs:  [ASSET, reserve, reserve_with_slippage, liabilities, ...]
#! Outputs: [...]
#!
#! Where:
#! - ASSET is the asset to be received, can be fungible or non-fungible
#!
#! Panics if:
#! - the same non-fungible asset already exists in the account.
#! - adding a fungible asset would result in amount overflow, i.e.,
#!   the total amount would be greater than 2^63.
#!
#! Invocation: call
@locals(4)
pub proc receive_asset
    loc_storew_be.0 exec.expand_asset
    # => [ASSET_KEY, ASSET_VALUE, reserve, reserve_with_slippage, liabilities, 0, pad(8)]
    exec.native_account::add_asset
    # => [ASSET_VALUE', reserve, reserve_with_slippage, liabilities, 0, pad(8)]
    loc_loadw_be.0
    # => [ASSET, reserve, reserve_with_slippage, liabilities, 0, pad(8)]
    procref.validate_and_update_state mem_storew_le.DYNAMIC_PROC_ADDR dropw push.DYNAMIC_PROC_ADDR
    dynexec
    # => [pad(16)]
end

#! Removes an asset from this accounts wallet and updates pools states
#!
#! Inputs: [ASSET, liabilities, reserve, reserve_with_slippage]
#! Returns: []
#!
#! loc.0-3: ASSET
@locals(4)
pub proc remove_asset_from_pool
    loc_storew_le.0
    # => [ASSET, liabilities, reserve, reserve_with_slippage]
    exec.expand_asset
    # => [ASSET_KEY, ASSET_VALUE, liabilities, reserve, reserve_with_slippage]
    exec.native_account::remove_asset
    # => [ASSET', liabilities, reserve, reserve_with_slippage]
    loc_loadw_le.0
    # => [ASSET, liabilities, reserve, reserve_with_slippage]
    exec.set_pool_state
    # => []
end

#proc validate_and_update_state
#   push.0 drop
#end

proc validate_and_update_state
   exec.set_pool_state
end

#! add new deposit: receive asset, update deposit mapping
#!
#! Inputs: [ASSET, beneficiary_suffix, beneficiary_prefix, lp_amount]
#! Outputs: [share_amount]
#!
#! loc 0-3 USER_LP_KEY
#! loc 4 lp_amount
@locals(5)
pub proc deposit
    #### Set user LP Amount ####
    exec.get_user_deposit_key
    # => [USER_LP_KEY, lp_amount]
    loc_storew_be.0
    movup.4
    # => [lp_amount, KEY]
    dup loc_store.4
    movdn.4
    # => [USER_LP_KEY, lp_amount]
    push.USER_DEPOSITS_MAPPING_SLOT[0..2]
    # => [slot_id_prefix, slot_id_suffix, USER_LP_KEY, lp_amount]
    exec.storage_utils::add_to_map_item drop
    # => []

    #### Set new total supply ####
    loc_load.4 padw loc_loadw_be.0
    # => [USER_LP_KEY, lp_amount]
    exec.get_lp_shares_total_supply_key
    # => [TOTAL_SUPPLY_KEY, lp_amount]
    push.USER_DEPOSITS_MAPPING_SLOT[0..2]
    # => [slot_id_prefix, slot_id_suffix, KEY, share_amount]
    exec.storage_utils::add_to_map_item
    # => []
end

#! Performs withdrawal of the asset on the account.
#!
#! Inputs: [user_id_suffix, user_id_prefix, lp_withdraw_amount, ASSET, liabilities, reserve, reserve_with_slippage]
#! loc.0: old_user_lp_shares
#!
#! loc.0: user_id_suffix
#! loc.1: user_id_prefix
#! loc.2: lp_withdraw_amount
#! loc.4-7: MIN_ASSET_OUT
#! loc.8: liabilities
#! loc.9: reserve
#! loc.10: reserve_with_slippage
#! loc.11: old_user_lp
#!
@locals(12)
pub proc withdraw
    # Store stack to locals
    loc_store.0 loc_store.1 loc_store.2 loc_storew_le.4 dropw loc_store.8 loc_store.9 loc_store.10
    # => []
    loc_load.1 loc_load.0 padw loc_loadw_le.4
    # => [ASSET, user_id_suffix, user_id_prefix]
    exec.get_user_deposit_key mem_storew_be.WITHDRAW_KEY_LOC
    # => [USER_LP_KEY]
    exec.get_user_deposit loc_store.11 loc_load.11 loc_load.2
    # => [lp_withdraw_amount, old_user_lp]
    sub
    # => [new_lp_amount]
    dup loc_load.11
    # => [old_lp_amount, new_lp_amount, new_lp_amount]

    # Check if new lp is smaller than old lp
    lt assert.err=ERR_LP_WITHDRAW_AMOUNT_EXCEEDS_USER_LP_SHARES
    # => [new_lp_amount]

    # Set new user LP
    padw mem_loadw_be.WITHDRAW_KEY_LOC push.USER_DEPOSITS_MAPPING_SLOT[0..2]
    # => [slot_id_prefix, slot_id_suffix, USER_LP_KEY, new_lp_amount]
    exec.storage_utils::set_map_item drop
    # => []

    # Set new total LP supply
    loc_load.2
    # => [lp_withdraw_amount]
    padw mem_loadw_be.WITHDRAW_KEY_LOC exec.get_lp_shares_total_supply_key
    # => [TOTAL_SUPPLY_KEY, lp_withdraw_amount]
    push.USER_DEPOSITS_MAPPING_SLOT[0..2]
    # => [slot_id_prefix, slot_id_suffix, TOTAL_SUPPLY_KEY, lp_withdraw_amount]
    exec.storage_utils::sub_from_map_item drop
    # => []
    exec.sys::truncate_stack
end


#! Returns user LP shares amount
#!
#! Inputs: [KEY]
#! Outputs: [share_amount]
#!
proc get_user_deposit
    # => [KEY]
    push.USER_DEPOSITS_MAPPING_SLOT[0..2]
    exec.active_account::get_map_item
    swap.3 drop drop drop
    # => [share_amount]
end


#! Returns user LP shares mapping  key
#!
#! Inputs: [ASSET, user_id_suffix, user_id_prefix]
#! Outputs: [KEY]
#!
proc get_user_deposit_key
    exec.address_from_asset
    # => [asset_account_prefix, asset_account_suffix, user_id_suffix, user_id_prefix]
    # => [KEY]
end

#! Returns user LP shares mapping  key
#!
#! Inputs: [ASSET]
#! Outputs: [KEY]
#!
proc get_lp_shares_total_supply_key
    exec.address_word_from_asset
end

#! Returns user LP shares emitted for deposit amount
#!
#! Inputs: [amount, KEY]
#! Outputs: [share_amount]
#!
proc compute_deposit_shares
    # @todo: implement
    movdn.4 dropw
end

#! Returns asset amount worth of LP shares
#!
#! Inputs: [share_amount, ASSET]
#! Outputs: [UPDATED_ASSET]
#!
proc compute_withdraw_amount
    # @todo: implement
    swap.4 drop
end


#! Returns ASSET AMMOUNT
#! Inputs: [ASSET]
#! Outputs: [amount]
#!
proc extract_asset_amount
    drop drop drop
end




#! UTILS
#! Returns ASSET ADDRESS followd by two 0 felts
#!
#! Inputs: [ASSET]
#! Outputs: [asset_account_suffix, asset_account_prefix, 0, 0]
#!
proc address_word_from_asset
    push.0 swap.3 drop
    push.0 swap.4 drop
end

#! Returns ASSET ADDRESS
#!
#! Inputs: [ASSET]
#! Outputs: [asset_account_suffix, asset_accout_prefix]
#!
proc address_from_asset
    swap.2 drop
    swap.2 drop
end

`;
