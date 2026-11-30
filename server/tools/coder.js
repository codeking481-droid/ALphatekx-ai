import { getIntegrationCredentials } from '../integrations/service.js'
import { buildProjectInContainer } from '../coder/container-runner.js'
import { createWorkspaceProject, getWorkspaceProjectManifest, getWorkspaceProjectPath } from '../coder/projects.js'
import { deployProjectToCloudflare, pushProjectToGithub } from '../coder/publish.js'
import { captureProjectPreview } from '../coder/preview.js'
import { registerTool } from './registry.js'

export function registerCoderTools(options = {}) {
  const unregister = [
    registerTool({
      id: 'coder_create_project',
      name: 'Create project files',
      description: 'Create a real project in the user workspace from specific source files. This is a file write and always requires approval; it does not execute uploaded scripts.',
      inputSchema: {
        type: 'object',
        properties: {
          project_name: { type: 'string', minLength: 1, maxLength: 41 },
          files: {
            type: 'array',
            minItems: 1,
            maxItems: 50,
            items: {
              type: 'object',
              properties: {
                path: { type: 'string', minLength: 1, maxLength: 512 },
                content: { type: 'string', maxLength: 262144 },
              },
              required: ['path', 'content'],
              additionalProperties: false,
            },
          },
        },
        required: ['project_name', 'files'],
        additionalProperties: false,
      },
      permissions: ['tool:approved'],
      requiresApproval: true,
      retrySafe: false,
      timeoutMs: 30_000,
      describeAction: ({ project_name, files }) => {
        const paths = Array.isArray(files) ? files.map((file) => file.path).slice(0, 12) : []
        const remaining = Math.max(0, (Array.isArray(files) ? files.length : 0) - paths.length)
        return [
          `Create ${Array.isArray(files) ? files.length : 0} new project files in workspace folder "${project_name}".`,
          ...paths.map((filePath) => `- ${filePath}`),
          ...(remaining ? [`- and ${remaining} more file(s)`] : []),
          'Existing files are never overwritten.',
        ].join('\n')
      },
      auditDetails: ({ project_name, files }) => ({
        project_name,
        file_count: Array.isArray(files) ? files.length : 0,
        paths: Array.isArray(files) ? files.map((file) => file.path).slice(0, 50) : [],
      }),
      validate: (input) => typeof input?.project_name === 'string' &&
        /^[a-z0-9][a-z0-9-]{0,40}$/i.test(input.project_name) &&
        Array.isArray(input.files) && input.files.length > 0 && input.files.length <= 50 &&
        input.files.every((file) => file && typeof file.path === 'string' &&
          typeof file.content === 'string' && file.content.length <= 262144),
      prepareApproval: async ({ input }) => ({
        screenshot: await (options.capturePreview || captureProjectPreview)({
          files: input.files,
          ...(options.launchBrowser ? { launchBrowser: options.launchBrowser } : {}),
        }),
      }),
      execute: async ({ input, userId, onProgress }) => {
        await onProgress({ stage: 'coder_project', message: `Creating ${input.files.length} approved project files.` })
        const project = await createWorkspaceProject({
          userId,
          projectName: input.project_name,
          files: input.files,
          workspaceDir: options.workspaceDir,
        })
        await onProgress({
          stage: 'coder_project',
          message: `Created ${project.file_count} files in ${project.project_path}.`,
          steps: project.files.map((file) => `Created ${file}`),
        })
        return project
      },
      verifyResult: (result) => Boolean(result && result.file_count > 0 && typeof result.project_path === 'string'),
    }),
    registerTool({
      id: 'coder_build_project',
      name: 'Build project in isolation',
      description: 'Install locked dependencies with npm scripts disabled, then run npm run build in a resource-limited Docker/Podman container with network disabled. No host files or credentials are mounted except the selected project workspace.',
      inputSchema: {
        type: 'object',
        properties: { project_name: { type: 'string', minLength: 1, maxLength: 41 } },
        required: ['project_name'],
        additionalProperties: false,
      },
      permissions: ['tool:approved'],
      requiresApproval: true,
      retrySafe: false,
      timeoutMs: 300_000,
      describeAction: ({ project_name }) => `Install dependencies safely and run the project's npm run build script in an isolated Oracle container for "${project_name}".`,
      auditDetails: ({ project_name }) => ({ project_name }),
      validate: (input) => typeof input?.project_name === 'string' &&
        /^[a-z0-9][a-z0-9-]{0,40}$/i.test(input.project_name),
      prepareApproval: async ({ userId, input }) => {
        const project = await getWorkspaceProjectPath({
          userId,
          projectName: input.project_name,
          workspaceDir: options.workspaceDir,
        })
        return {
          screenshot: await (options.capturePreview || captureProjectPreview)({
            distPath: project.path,
            ...(options.launchBrowser ? { launchBrowser: options.launchBrowser } : {}),
          }),
        }
      },
      execute: async ({ input, userId, signal, onProgress }) => {
        const project = await getWorkspaceProjectManifest({
          userId,
          projectName: input.project_name,
          workspaceDir: options.workspaceDir,
        })
        if (typeof project.manifest.scripts.build !== 'string') throw new Error('The project has no npm build script.')
        const build = await (options.buildProject || buildProjectInContainer)({
          projectPath: project.path,
          hasLockfile: project.hasLockfile,
          signal,
          onProgress,
          ...(options.findRuntime ? { findRuntime: options.findRuntime } : {}),
          ...(options.runCommand ? { runCommand: options.runCommand } : {}),
        })
        const screenshot = await (options.capturePreview || captureProjectPreview)({
          distPath: `${project.path}/dist`,
          ...(options.launchBrowser ? { launchBrowser: options.launchBrowser } : {}),
        })
        await onProgress({
          stage: 'coder_build',
          message: `Build passed and Biz Computer previewed ${input.project_name}.`,
          screenshot,
          steps: [
            'Dependencies installed in isolated container',
            'Build ran with network disabled',
            `Verified ${build.file_count} output files`,
            'Opened the static build in Biz Computer',
          ],
          build_log: build.log,
        })
        return build
      },
      verifyResult: (result) => Boolean(result && result.status === 'passed' &&
        Number.isInteger(result.file_count) && result.file_count > 0),
    }),
    registerTool({
      id: 'github_push',
      name: 'Push project to GitHub',
      description: 'Create a private GitHub repository when needed or commit approved project source files to a selected owner/repository using the user’s encrypted GitHub token. The token is never placed in project files or sent to the browser.',
      inputSchema: {
        type: 'object',
        properties: {
          project_name: { type: 'string', minLength: 1, maxLength: 41 },
          repository: { type: 'string', minLength: 3, maxLength: 200 },
        },
        required: ['project_name'],
        additionalProperties: false,
      },
      permissions: ['tool:approved'],
      requiresApproval: true,
      retrySafe: false,
      timeoutMs: 300_000,
      describeAction: ({ project_name, repository }) =>
        `Push "${project_name}" source files to ${repository || `a new private GitHub repository named ${project_name}`} using your connected GitHub account.`,
      auditDetails: ({ project_name, repository }) => ({ project_name, repository: repository || null }),
      validate: (input) => typeof input?.project_name === 'string' &&
        /^[a-z0-9][a-z0-9-]{0,40}$/i.test(input.project_name) &&
        (input.repository === undefined || (typeof input.repository === 'string' && input.repository.length <= 200)),
      prepareApproval: async ({ userId, input, database }) => {
        const credential = await getIntegrationCredentials({ userId, providerId: 'github', database })
        if (!credential?.token) throw new Error('GitHub not connected. Add a token in Settings > Coder connections first.')
        const project = await getWorkspaceProjectPath({
          userId,
          projectName: input.project_name,
          workspaceDir: options.workspaceDir,
        })
        return {
          screenshot: await (options.capturePreview || captureProjectPreview)({
            distPath: `${project.path}/dist`,
            ...(options.launchBrowser ? { launchBrowser: options.launchBrowser } : {}),
          }),
        }
      },
      execute: async ({ input, userId, database, onProgress }) =>
        (options.pushProject || pushProjectToGithub)({
          userId,
          projectName: input.project_name,
          repository: input.repository || null,
          database,
          workspaceDir: options.workspaceDir,
          onProgress,
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        }),
      verifyResult: (result) => Boolean(result && result.status === 'pushed' &&
        typeof result.commit === 'string' && /^[a-f0-9]{40}$/i.test(result.commit) &&
        typeof result.url === 'string' && /^https:\/\/github\.com\//i.test(result.url)),
    }),
    registerTool({
      id: 'cloudflare_deploy',
      name: 'Deploy project to Cloudflare Pages',
      description: 'Deploy an already-built dist/ directory to the user’s Cloudflare Pages account with Wrangler inside an isolated container. Only the read-only dist folder and the deployment token enter that clean container; project build scripts do not run there.',
      inputSchema: {
        type: 'object',
        properties: { project_name: { type: 'string', minLength: 1, maxLength: 41 } },
        required: ['project_name'],
        additionalProperties: false,
      },
      permissions: ['tool:approved'],
      requiresApproval: true,
      retrySafe: false,
      timeoutMs: 240_000,
      describeAction: ({ project_name }) => `Deploy the existing dist/ build for "${project_name}" to Cloudflare Pages. This publishes the site publicly.`,
      auditDetails: ({ project_name }) => ({ project_name }),
      validate: (input) => typeof input?.project_name === 'string' &&
        /^[a-z0-9][a-z0-9-]{0,40}$/i.test(input.project_name),
      prepareApproval: async ({ userId, input, database }) => {
        const credential = await getIntegrationCredentials({ userId, providerId: 'cloudflare', database })
        if (!credential?.token || !credential?.account_id) {
          throw new Error('Cloudflare not connected. Add an Account ID and Pages:Edit token in Settings > Coder connections first.')
        }
        const project = await getWorkspaceProjectPath({
          userId,
          projectName: input.project_name,
          workspaceDir: options.workspaceDir,
        })
        return {
          screenshot: await (options.capturePreview || captureProjectPreview)({
            distPath: `${project.path}/dist`,
            ...(options.launchBrowser ? { launchBrowser: options.launchBrowser } : {}),
          }),
        }
      },
      execute: async ({ input, userId, database, onProgress }) =>
        (options.deployProject || deployProjectToCloudflare)({
          userId,
          projectName: input.project_name,
          database,
          workspaceDir: options.workspaceDir,
          onProgress,
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          ...(options.findRuntime ? { findRuntime: options.findRuntime } : {}),
          ...(options.runCommand ? { runCommand: options.runCommand } : {}),
        }),
      verifyResult: (result) => Boolean(result && result.status === 'deployed' &&
        typeof result.url === 'string' && /^https:\/\/(?:[a-z0-9-]+\.)+pages\.dev\/?$/i.test(result.url)),
    }),
  ]
  return () => unregister.forEach((remove) => remove())
}
