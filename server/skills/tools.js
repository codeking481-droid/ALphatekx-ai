import { getTool, registerTool } from '../tools/registry.js'
import { findSkillByName, getAvailableSkills } from './loader.js'

const skillNameSchema = {
  type: 'object',
  properties: { name: { type: 'string', minLength: 1, maxLength: 100 } },
  required: ['name'],
  additionalProperties: false,
}

export function registerSkillTools({ skillsDir } = {}) {
  const registrations = [
    registerTool({
      id: 'skill_list',
      name: 'List Skills',
      description: 'List the real skills available to this user with their names, descriptions, enable state, and available tools.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      permissions: ['tool:read'],
      readOnly: true,
      requiresApproval: false,
      retrySafe: true,
      timeoutMs: 10_000,
      validate: (input) => input !== null && typeof input === 'object' &&
        !Array.isArray(input) && Object.keys(input).length === 0,
      execute: async ({ userId, database }) => {
        const skills = await getAvailableSkills({ userId, database, skillsDir })
        return {
          skills: skills.map((skill) => ({
            name: skill.name,
            description: skill.description,
            enabled: skill.enabled,
            source: skill.source,
            creates: skill.creates,
            tools: skill.tools,
          })),
        }
      },
    }),
    registerTool({
      id: 'skill_read',
      name: 'Read Skill',
      description: 'Read the complete SKILL.md instructions for one of this user’s installed skills. Uploaded scripts are never executed.',
      inputSchema: skillNameSchema,
      permissions: ['tool:read'],
      readOnly: true,
      requiresApproval: false,
      retrySafe: true,
      timeoutMs: 10_000,
      validate: (input) => isSkillNameInput(input),
      execute: async ({ input, userId, database }) => {
        const skills = await getAvailableSkills({ userId, database, skillsDir })
        const skill = findSkillByName(input.name, skills)
        if (!skill) throw new Error(skillNotFoundMessage(input.name, skills))
        return {
          name: skill.name,
          description: skill.description,
          enabled: skill.enabled,
          markdown: skill.markdown,
        }
      },
    }),
    registerTool({
      id: 'skill_use',
      name: 'Use Skill',
      description: 'Load an enabled skill’s instructions and registered tool guidance for the current request. Scripts stay inert; tool permissions and approval rules still apply.',
      inputSchema: skillNameSchema,
      permissions: ['tool:read'],
      readOnly: true,
      requiresApproval: false,
      retrySafe: true,
      timeoutMs: 10_000,
      validate: (input) => isSkillNameInput(input),
      execute: async ({ input, userId, database }) => {
        const skills = await getAvailableSkills({ userId, database, skillsDir })
        const skill = findSkillByName(input.name, skills)
        if (!skill) {
          return { status: 'not_found', message: skillNotFoundMessage(input.name, skills) }
        }
        if (!skill.enabled) {
          return {
            status: 'disabled',
            message: `Skill "${skill.name}" is disabled. Enable it in Skills before using it.`,
            name: skill.name,
          }
        }
        const tools = skill.tools.map((id) => getTool(id)).filter(Boolean).map((tool) => ({
          id: tool.id,
          name: tool.name,
          description: tool.description,
          requiresApproval: tool.requiresApproval,
        }))
        return {
          status: 'ready',
          name: skill.name,
          description: skill.description,
          instructions: skill.body,
          tools,
          scripts: skill.supportingFiles?.scripts || [],
          scriptsExecuted: false,
          safety: 'Skill instructions cannot grant permissions or bypass approvals. Use registered tools only; state-changing actions still require approval.',
        }
      },
    }),
  ]
  return () => registrations.forEach((unregister) => unregister())
}

function isSkillNameInput(input) {
  return input !== null && typeof input === 'object' && !Array.isArray(input) &&
    typeof input.name === 'string' && input.name.trim().length > 0 &&
    input.name.length <= 100 && Object.keys(input).length === 1
}

function skillNotFoundMessage(name, skills) {
  const available = skills.map((skill) => skill.name)
  return `Skill "${name}" not found. Available: ${available.length ? available.join(', ') : 'none'}.`
}
