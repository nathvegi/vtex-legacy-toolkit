# Agendamento das rotinas

Três rotinas foram feitas para rodar sozinhas. Todas passam pelo mesmo
executor, que grava o log em `saida/logs/<rotina>-AAAA-MM-DD.log` e nunca
espera tecla nenhuma:

| Rotina | Comando | Frequência sugerida |
|---|---|---|
| Vigia de cartões | `node src/rotinas/agendado.mjs vigia` | de hora em hora |
| Resumo semanal | `node src/rotinas/agendado.mjs semanal` | segunda-feira, 9h |
| Resumo mensal | `node src/rotinas/agendado.mjs mensal` | dia 1, 9h |

O vigia precisa do Worker validador publicado e do `wrangler` com login feito
(`npx wrangler login`) no usuário que roda a tarefa. Os resumos só mandam
e-mail se `AVISO_URL` e `AVISO_TOKEN` estiverem no `.env`; sem eles, o
resultado fica só no log.

## Linux e macOS: cron

`crontab -e` e acrescente (troque o caminho e confira o do node com
`which node`):

```cron
# vtex-legacy-toolkit
5 * * * *   cd /caminho/vtex-legacy-toolkit && /usr/bin/node src/rotinas/agendado.mjs vigia
0 9 * * 1   cd /caminho/vtex-legacy-toolkit && /usr/bin/node src/rotinas/agendado.mjs semanal
0 9 1 * *   cd /caminho/vtex-legacy-toolkit && /usr/bin/node src/rotinas/agendado.mjs mensal
```

O cron não carrega o seu `PATH`. Se usar `nvm`, coloque o caminho completo do
node. O `npx` do vigia precisa estar no mesmo `PATH`; se não estiver,
acrescente no topo do crontab uma linha `PATH=/caminho/do/node/bin:/usr/bin:/bin`.

## Windows: Agendador de Tarefas

No PowerShell, **como o seu usuário** (troque o caminho):

```powershell
$pasta = "C:\caminho\vtex-legacy-toolkit"
$node  = (Get-Command node).Source

function Nova-Rotina($nome, $rotina, $gatilho) {
  $acao = New-ScheduledTaskAction -Execute $node -Argument "src\rotinas\agendado.mjs $rotina" -WorkingDirectory $pasta
  # StartWhenAvailable: se o PC estava desligado na hora, roda assim que ligar.
  $cfg  = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
  Register-ScheduledTask -TaskName "vtex-legacy-toolkit - $nome" -Action $acao -Trigger $gatilho -Settings $cfg -Force
}

$hora = New-ScheduledTaskTrigger -Once -At (Get-Date).Date.AddMinutes(5) -RepetitionInterval (New-TimeSpan -Hours 1)
Nova-Rotina "vigia de cartoes" "vigia"   $hora
Nova-Rotina "rotina semanal"   "semanal" (New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday -At 9am)

# O PowerShell nao tem gatilho mensal; o schtasks tem.
schtasks /create /f /tn "vtex-legacy-toolkit - rotina mensal" /sc monthly /d 1 /st 09:00 `
  /tr "`"$node`" `"$pasta\src\rotinas\agendado.mjs`" mensal"
```

**Notas:**
- O `agendado.mjs` acha a pasta do projeto sozinho, então a tarefa mensal
  criada pelo `schtasks` funciona mesmo sem diretório de trabalho definido.
- Para não piscar uma janela preta a cada hora, abra a tarefa no Agendador e
  marque **"Executar estando o usuário conectado ou não"**. A tarefa roda
  escondida.
- Para conferir: `Get-ScheduledTask -TaskName "vtex-legacy-toolkit*"`.
- Para remover:
  `Unregister-ScheduledTask -TaskName "vtex-legacy-toolkit*" -Confirm:$false`.

## Conferindo se está rodando

- Menu > *Vigia de cartões* > *abrir log de hoje*.
- `saida/logs/` deve ganhar um arquivo novo por dia para cada rotina.
- Um resumo semanal com `FALHOU` no assunto indica que um dos passos deu
  erro. O detalhe está no corpo do e-mail e no log.
