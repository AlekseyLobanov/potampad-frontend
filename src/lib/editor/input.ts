import { Transaction } from '@codemirror/state';
import type { WireEdit } from '../sync/consumer';

export type InputKind =
  | NonNullable<WireEdit['input_kind']>
  | 'cursor_move'
  | 'backlog'
  | 'none';

export function classify(transaction: Transaction, backlog = false): InputKind {
  if (transaction.annotation(Transaction.remote)) return 'none';
  if (!transaction.docChanged)
    return transaction.selection ? 'cursor_move' : 'none';
  if (backlog) return 'backlog';
  if (transaction.isUserEvent('input.type.compose')) return 'ime';
  if (transaction.isUserEvent('input.paste')) return 'paste';
  if (transaction.isUserEvent('input.drop')) return 'drop';
  if (transaction.isUserEvent('input.complete')) return 'completion';
  if (transaction.isUserEvent('undo')) return 'undo';
  if (transaction.isUserEvent('redo')) return 'redo';
  if (
    transaction.isUserEvent('input.type') ||
    transaction.isUserEvent('delete')
  )
    return 'typing';
  return 'unknown';
}
