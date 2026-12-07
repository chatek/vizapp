import type { AvailableCommand, AvailableCommandSource, AvailableCommandSubcommand } from '../types/api'

/**
 * The runtime's live slash-command catalog (`get_available_commands` /
 * `available_commands_update`). Every parser fails closed: a malformed payload
 * returns null so the caller keeps the static menu instead of rendering
 * half-validated rows.
 */
const COMMAND_SOURCES: Readonly<Record<string, true>> = {
  builtin: true,
  skill: true,
  extension: true,
  custom: true,
  mcp_prompt: true,
  file: true,
}

/** Sources whose prompt is dispatched inside the agent and answered with `agentInvoked: false`. */
const AGENT_COMMAND_SOURCES: Readonly<Partial<Record<AvailableCommandSource, true>>> = {
  extension: true,
  skill: true,
  custom: true,
}

export interface CommandMenuItem {
  command: string
  detail: string
}

export interface VclawVerb {
  verb: string
  detail: string
}

function parseSubcommand(raw: unknown): AvailableCommandSubcommand | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const value = raw as Record<string, unknown>
  if (typeof value.name !== 'string' || !value.name.trim()) return null
  if (value.description !== undefined && typeof value.description !== 'string') return null
  if (value.usage !== undefined && typeof value.usage !== 'string') return null
  return {
    name: value.name.trim(),
    ...(value.description === undefined ? {} : { description: value.description as string }),
    ...(value.usage === undefined ? {} : { usage: value.usage as string }),
  }
}

function parseCommand(raw: unknown): AvailableCommand | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const value = raw as Record<string, unknown>
  const name = typeof value.name === 'string' ? value.name.trim().replace(/^\/+/, '') : ''
  if (!name || /\s/.test(name)) return null
  if (typeof value.source !== 'string' || COMMAND_SOURCES[value.source] !== true) return null
  if (value.description !== undefined && typeof value.description !== 'string') return null
  let aliases: string[] | undefined
  if (value.aliases !== undefined) {
    if (!Array.isArray(value.aliases) || !value.aliases.every((alias) => typeof alias === 'string' && alias.trim())) return null
    aliases = value.aliases.map((alias) => (alias as string).trim())
  }
  let input: { hint: string } | undefined
  if (value.input !== undefined) {
    const candidate = value.input
    if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate) || typeof (candidate as Record<string, unknown>).hint !== 'string') return null
    input = { hint: (candidate as Record<string, unknown>).hint as string }
  }
  let subcommands: AvailableCommandSubcommand[] | undefined
  if (value.subcommands !== undefined) {
    if (!Array.isArray(value.subcommands)) return null
    const parsed: AvailableCommandSubcommand[] = []
    for (const entry of value.subcommands) {
      const subcommand = parseSubcommand(entry)
      if (!subcommand) return null
      parsed.push(subcommand)
    }
    subcommands = parsed
  }
  return {
    name,
    source: value.source as AvailableCommandSource,
    ...(aliases === undefined ? {} : { aliases }),
    ...(value.description === undefined ? {} : { description: value.description as string }),
    ...(input === undefined ? {} : { input }),
    ...(subcommands === undefined ? {} : { subcommands }),
  }
}

export function parseAvailableCommands(value: unknown): AvailableCommand[] | null {
  if (!Array.isArray(value)) return null
  const commands: AvailableCommand[] = []
  for (const raw of value) {
    const command = parseCommand(raw)
    if (!command) return null
    commands.push(command)
  }
  return commands
}

/** The `get_available_commands` RPC response (`{ success, data: { commands } }`). */
export function availableCommandsFromResponse(response: unknown): AvailableCommand[] | null {
  if (typeof response !== 'object' || response === null || Array.isArray(response)) return null
  const value = response as Record<string, unknown>
  if (value.success !== true) return null
  const data = value.data
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null
  return parseAvailableCommands((data as Record<string, unknown>).commands)
}

export function availableCommandsFromEvent(event: unknown): AvailableCommand[] | null {
  if (typeof event !== 'object' || event === null || Array.isArray(event)) return null
  return parseAvailableCommands((event as Record<string, unknown>).commands)
}

/**
 * A `/name …` prompt whose command the agent dispatches itself. Builtin commands
 * (`/compact`, `/mcp`, …) keep their own renderer paths, so only extension, skill
 * and custom entries are admitted here.
 */
export function isAgentCommandPrompt(prompt: string, commands: readonly AvailableCommand[] | null | undefined): boolean {
  if (!commands?.length) return false
  const trimmed = prompt.trimStart()
  if (!trimmed.startsWith('/')) return false
  const token = trimmed.slice(1).split(/\s/, 1)[0]
  if (!token) return false
  return commands.some((command) => AGENT_COMMAND_SOURCES[command.source] === true
    && (command.name === token || command.aliases?.includes(token)))
}

/**
 * Rows for the composer's command menu. Null means "no catalog": the caller
 * keeps today's static list. Subcommands are offered as their full invocation.
 */
export function commandMenuItems(commands: readonly AvailableCommand[] | null | undefined): CommandMenuItem[] | null {
  if (!commands?.length) return null
  const items: CommandMenuItem[] = []
  for (const command of commands) {
    const invocation = `/${command.name}`
    items.push({ command: invocation, detail: command.description ?? `${command.source} command` })
    for (const subcommand of command.subcommands ?? []) {
      const label = `${invocation} ${subcommand.name}`
      items.push({ command: label, detail: subcommand.description ?? subcommand.usage ?? label })
    }
  }
  return items
}

/** Palette verbs mirror the live `/vclaw` subcommands; null keeps the built-in list. */
export function vclawVerbsFromCommands(commands: readonly AvailableCommand[] | null | undefined): VclawVerb[] | null {
  const vclaw = commands?.find((command) => command.name === 'vclaw')
  if (!vclaw?.subcommands?.length) return null
  return vclaw.subcommands.map((subcommand) => ({
    verb: subcommand.name,
    detail: subcommand.description ?? subcommand.usage ?? `Send /vclaw ${subcommand.name} in the active thread`,
  }))
}
