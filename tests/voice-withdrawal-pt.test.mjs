import assert from 'node:assert/strict'
import test from 'node:test'
import { cancelled, isCancelUtterance, recordingIntent } from '../desktop/voice-intent.mjs'
import { withdrawn } from '../src/local.mjs'

test('spoken Portuguese withdrawals release nothing and cancel the turn', () => {
  for (const stop of [
    'pare',
    'Pare.',
    'para tudo',
    'por favor, pare',
    'esquece',
    'esquece isso',
    'deixa pra lá',
    'deixe para lá',
    'cancele',
    'cancele isso',
    'não clique',
    'não clica nisso',
    'não faça isso',
    'não faz isso',
    'não envie',
    'clique em Salvar, não, pare',
    'clique em Salvar pare',
    'clique em Salvar não, pare',
    'pare agora',
    'pare com isso',
    'esquece isso aí',
    'deixa pra lá então',
    'cancele a operação',
    'pare, obrigado',
    'ah esquece',
    'melhor não',
    'pode parar',
    'nao clique',
    'não aperte',
    'não precisa clicar',
  ]) {
    assert.equal(withdrawn(stop), true, 'withdrawn missed: ' + stop)
    assert.equal(cancelled(stop), true, 'cancelled missed: ' + stop)
    assert.equal(isCancelUtterance(stop), true, 'isCancelUtterance missed: ' + stop)
    assert.ok(recordingIntent(stop), 'recordingIntent missed: ' + stop)
  }
})

test('ordinary Portuguese commands are not withdrawals', () => {
  for (const command of [
    'clique em Salvar',
    'abra a página para Ana',
    'cancele a reunião de sexta',
    'não esquece de salvar',
    'isso não faz sentido, abra os filtros',
    'escreva "não clique" no título',
    'clique no botão Pare de receber e-mails',
    'clique no botão Pare',
    'clique em Pare',
    'clique no botão Não envie',
    'clique em Não clique',
    'selecione a opção para tudo',
    'pare o vídeo',
    'não pare',
    'não esquece isso',
  ]) {
    assert.equal(withdrawn(command), false, 'withdrawn falsely matched: ' + command)
    assert.equal(cancelled(command), false, 'cancelled falsely matched: ' + command)
  }
})
