import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { getTool } from './registry.js'
import { registerCoderTools } from './coder.js'
import { parsePlanGraph } from '../intelligence/plan-graph.js'

const USER_ID = 'coder-tools-test'

test('explicit publish and deploy workflows retain separately approved ordered actions', () => {
  const unregister = registerCoderTools()
  try {
    const allowedToolIds = ['coder_create_project', 'coder_build_project', 'github_push', 'cloudflare_deploy']
    const tools = allowedToolIds.map((id) => getTool(id))
    assert.ok(tools.every((tool) => tool.requiresApproval))
    const toolTask = (id, toolId, toolInput, dependencies = []) => ({
      id,
      description: `Run ${toolId}`,
      type: 'tool',
      requiredInputs: [
        { kind: 'tool_output', description: 'Tool result', toolId },
        ...(dependencies.length ? [{
          kind: 'task_output',
          description: 'Verified prerequisite',
          sourceTaskId: dependencies[0],
        }] : []),
      ],
      dependencies,
      expectedOutput: 'Verified result',
      acceptanceCriteria: ['Result verified'],
      riskClassification: 'medium',
      requiredCapability: 'tool_execution',
      specialistRole: 'execution',
      maxAttempts: 1,
      completionConditions: ['Tool action completed'],
      toolInput,
    })
    const graph = parsePlanGraph(JSON.stringify({
      tasks: [
        toolTask('create-project', 'coder_create_project', {
          project_name: 'skin-snap',
          files: [
            { path: 'package.json', content: '{"scripts":{"build":"vite build"}}' },
            { path: 'index.html', content: '<main>SkinSnap</main>' },
          ],
        }),
        toolTask('build-project', 'coder_build_project', { project_name: 'skin-snap' }, ['create-project']),
        toolTask('push-project', 'github_push', { project_name: 'skin-snap' }, ['build-project']),
        toolTask('deploy-project', 'cloudflare_deploy', { project_name: 'skin-snap' }, ['build-project']),
      ],
    }), {
      allowedToolIds,
      requiresExternalAction: true,
      toolContext: { coderWorkflow: { pushToGithub: true, deployToCloudflare: true } },
    })

    assert.deepEqual(graph.tasks.map((task) => task.id), [
      'coder-create-project',
      'coder-build-project',
      'coder-github-push',
      'coder-cloudflare-deploy',
    ])
    assert.deepEqual(graph.tasks[1].dependencies, ['coder-create-project'])
    assert.deepEqual(graph.tasks[2].dependencies, ['coder-build-project'])
    assert.deepEqual(graph.tasks[3].dependencies, ['coder-build-project'])
  } finally {
    unregister()
  }
})

test('a project request needs only creation and build unless publication is requested', () => {
  const unregister = registerCoderTools()
  try {
    const allowedToolIds = ['coder_create_project', 'coder_build_project']
    const createTask = {
      id: 'create-project',
      description: 'Create a portfolio project.',
      type: 'tool',
      requiredInputs: [{ kind: 'tool_output', description: 'Created project', toolId: 'coder_create_project' }],
      dependencies: [],
      expectedOutput: 'Project files created',
      acceptanceCriteria: ['Project files created'],
      riskClassification: 'medium',
      requiredCapability: 'tool_execution',
      specialistRole: 'execution',
      maxAttempts: 1,
      completionConditions: ['Files created'],
      toolInput: {
        project_name: 'portfolio',
        files: [
          { path: 'package.json', content: '{"scripts":{"build":"vite build"}}' },
          { path: 'index.html', content: '<main>Portfolio</main>' },
        ],
      },
    }
    const buildTask = {
      id: 'build-project',
      description: 'Build the portfolio.',
      type: 'tool',
      requiredInputs: [
        { kind: 'tool_output', description: 'Built project', toolId: 'coder_build_project' },
        { kind: 'task_output', description: 'Created project', sourceTaskId: 'create-project' },
      ],
      dependencies: ['create-project'],
      expectedOutput: 'Build passed',
      acceptanceCriteria: ['Build passed'],
      riskClassification: 'medium',
      requiredCapability: 'tool_execution',
      specialistRole: 'execution',
      maxAttempts: 1,
      completionConditions: ['Build passed'],
      toolInput: { project_name: 'portfolio' },
    }
    const graph = parsePlanGraph(JSON.stringify({ tasks: [createTask, buildTask] }), {
      allowedToolIds,
      requiresExternalAction: true,
      toolContext: { coderWorkflow: { pushToGithub: false, deployToCloudflare: false } },
    })

    assert.deepEqual(graph.tasks.map((task) => task.requiredInputs[0].toolId), allowedToolIds)
  } finally {
    unregister()
  }
})

test('coder workflow repairs duplicate and missing tool tasks into one ordered create/build plan', () => {
  const unregister = registerCoderTools()
  try {
    const createInput = {
      project_name: 'python-portfolio',
      files: [
        { path: 'package.json', content: '{"scripts":{"build":"vite build"}}' },
        { path: 'index.html', content: '<!doctype html><html><body>Python portfolio</body></html>' },
      ],
    }
    const duplicateCreateTask = (id, toolInput) => ({
      id,
      description: 'Create project files.',
      type: 'tool',
      requiredInputs: [{
        kind: 'tool_output',
        description: 'Project files result.',
        toolId: 'coder_create_project',
      }],
      dependencies: [],
      expectedOutput: 'Project files created',
      acceptanceCriteria: ['Project files created'],
      riskClassification: 'medium',
      requiredCapability: 'tool_execution',
      specialistRole: 'execution',
      maxAttempts: 1,
      completionConditions: ['Files created'],
      toolInput,
    })
    const graph = parsePlanGraph(JSON.stringify({
      tasks: [
        duplicateCreateTask('create-project', createInput),
        duplicateCreateTask('duplicate-create', { project_name: 'python-portfolio' }),
      ],
    }), {
      allowedToolIds: ['coder_create_project', 'coder_build_project'],
      requiresExternalAction: true,
      message: 'Create a website for me.',
      toolContext: { coderWorkflow: { pushToGithub: false, deployToCloudflare: false } },
    })

    assert.deepEqual(graph.tasks.map((item) =>
      item.requiredInputs.find((input) => input.kind === 'tool_output').toolId), [
      'coder_create_project',
      'coder_build_project',
    ])
    assert.deepEqual(graph.tasks[1].dependencies, ['coder-create-project'])
    assert.equal(graph.tasks[0].toolInput.project_name, 'python-portfolio')
    assert.equal(graph.tasks[1].toolInput.project_name, 'python-portfolio')
  } finally {
    unregister()
  }
})

test('coder creates project files and reports a verified build preview without claiming deployment', async () => {
  const workspaceDir = await mkdtemp(path.join(os.tmpdir(), 'biz-coder-tool-test-'))
  const progress = []
  const unregister = registerCoderTools({
    workspaceDir,
    buildProject: async ({ projectPath, onProgress }) => {
      await onProgress({ stage: 'coder_build', message: 'Build passed.' })
      await mkdir(path.join(projectPath, 'dist'))
      await writeFile(path.join(projectPath, 'dist', 'index.html'), '<main>Built</main>')
      return { status: 'passed', file_count: 1, total_bytes: 18, log: 'build succeeded' }
    },
    capturePreview: async () => 'data:image/jpeg;base64,cHJldmlldw==',
  })
  try {
    const createTool = getTool('coder_create_project')
    const buildTool = getTool('coder_build_project')
    const created = await createTool.execute({
      input: {
        project_name: 'skin-snap',
        files: [
          { path: 'package.json', content: '{"scripts":{"build":"vite build"}}' },
          { path: 'index.html', content: '<main>SkinSnap</main>' },
        ],
      },
      userId: USER_ID,
      onProgress: async (update) => progress.push(update),
    })
    const approvalPreview = await buildTool.prepareApproval({
      input: { project_name: 'skin-snap' },
      userId: USER_ID,
    })
    const built = await buildTool.execute({
      input: { project_name: 'skin-snap' },
      userId: USER_ID,
      signal: null,
      onProgress: async (update) => progress.push(update),
    })

    assert.equal(created.file_count, 2)
    assert.match(approvalPreview.screenshot, /^data:image\/jpeg;base64,/)
    assert.equal(buildTool.verifyResult(built), true)
    assert.equal(progress.at(-1).stage, 'coder_build')
    assert.match(progress.at(-1).screenshot, /^data:image\/jpeg;base64,/)
    assert.ok(progress.at(-1).steps.includes('Build ran with network disabled'))
  } finally {
    unregister()
    await rm(workspaceDir, { recursive: true, force: true })
  }
})

test('coder publishing approval fails clearly when the GitHub connection is missing', async () => {
  const unregister = registerCoderTools()
  try {
    const tool = getTool('github_push')
    await assert.rejects(() => tool.prepareApproval({
      userId: USER_ID,
      database: { query: async () => ({ rows: [] }) },
    }), /GitHub not connected/)
  } finally {
    unregister()
  }
})
