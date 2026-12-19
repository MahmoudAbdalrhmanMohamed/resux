import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * The deployment files a project gets, from one place.
 *
 * `resux deploy` writes these, and a scaffolded app starts with the same three files written by this module - so a fresh
 * project can run `resux deploy` without a flag, and the document a developer reads before choosing a host is the
 * document the generator writes. One document covers Node, Docker and Nitro: a person should not have to know which
 * preset they will deploy with before they can read how to deploy.
 */

export const DEPLOYMENT_FILES = ["DEPLOYMENT.md", "Dockerfile", ".dockerignore"] as const;

export function createDeploymentGuide(): string {
  const dockerSection = `
## Docker

\`\`\`sh
docker build -t resux-app .
docker run --rm -p 3000:3000 resux-app
\`\`\`

That build passes no secret: the Halal report is left unsigned and the server starts.

To sign the report, pass the secret to the build and give the running container the same secret. A signed build refuses to
start without it:

\`\`\`sh
docker build --secret id=resux_halal_report_signing_secret,src=./.halal-secret -t resux-app .
docker run --rm -p 3000:3000 -e RESUX_HALAL_REPORT_SIGNING_SECRET="$(cat .halal-secret)" resux-app
\`\`\`

The image runs as the \`node\` user and the app directory is owned by it.
`;
  const nitroSection = `
## Nitro

Install the Nitro build dependencies:

\`\`\`sh
npm install -D nitropack h3
\`\`\`

Build Resux. The default production build creates both \`.resux\` and Nitro \`.output\`:

\`\`\`sh
npm run build
node .output/server/index.mjs
\`\`\`

Nitro reads \`NITRO_PRESET\` for provider-specific output. For example:

\`\`\`sh
NITRO_PRESET=vercel npx nitro build
\`\`\`

\`resux build\` keeps two entries in \`nitro.config.ts\` current: the generated plugins list, which registers the
framework's own Nitro plugins (the Halal report guard and the public-asset range handler), and the \`.resux/public\` and
\`.resux/client\` public asset entries. It only rewrites the shapes it wrote itself. If you edit either one, the build
leaves your version alone and, when the range plugin is no longer registered, warns that ranged requests for files in
\`public/\` will be served whole.
The generated Nitro handler wraps the Resux Node request handler. \`resux build\` runs Nitro from the project root so \`.output\` can be started with Node.
`;

  return `# Deployment

## Node Server

\`\`\`sh
npm install
npm run build
npm run start:public
\`\`\`

\`npm run start\` binds \`localhost\`, which is what you want when you run the build on the machine that made it. \`npm run start:public\` binds every interface, which is what a host or a container needs; the Dockerfile below uses it.

The production server reads \`PORT\`, so most Node hosts can run the same start command:

\`\`\`sh
PORT=3000 npm run start:public
\`\`\`

Health checks can call:

\`\`\`txt
/__resux/health
\`\`\`
${dockerSection}
${nitroSection}
## Diagnostics

\`\`\`sh
npm run inspect
npm run inspect -- --json
\`\`\`

Production serving enables Resux default security headers. Disable them only when a host or reverse proxy owns those headers:

\`\`\`sh
resux start . --no-security-headers
\`\`\`
`;
}

export function createDockerfile(): string {
  return `# syntax=docker/dockerfile:1
FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
# --ignore-scripts keeps a dependency's install scripts from running during the image build. A dependency that needs one
# has to run it explicitly in a later step, for example: npm rebuild <package>
RUN npm ci --ignore-scripts
COPY . .
# The secret is optional: a build without it produces an unsigned report and the server still starts, which is what a
# plain docker build does. Passing it signs the report, and then the container needs the same secret at run time or it
# refuses to start. BuildKit mounts it for this step only, so it never reaches a layer or image history:
#   docker build --secret id=resux_halal_report_signing_secret,src=./.halal-secret -t resux-app .
# The 2>/dev/null is for the plain build: the mount is optional, so the file is not there and cat would print a
# missing-file error that reads like a failure in a build that is working as intended.
RUN --mount=type=secret,id=resux_halal_report_signing_secret \\
    RESUX_HALAL_REPORT_SIGNING_SECRET="$(cat /run/secrets/resux_halal_report_signing_secret 2>/dev/null)" npm run build
RUN npm prune --omit=dev

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
# The image ships the node user's own files and runs as that user, so the server never needs a writable layer or root:
# a container that runs as root turns any write bug into a write to the host's mounted volumes.
COPY --from=build --chown=node:node /app /app
# COPY does not chown the destination directory itself, and WORKDIR created it as root, so the framework's own writes into
# the app root need this line as well as the copy's chown.
RUN chown node:node /app
USER node
EXPOSE 3000
# \`start\` binds loopback, which is right for a laptop and wrong for a container: this entrypoint serves the
# artifact to whoever reaches the host, so it uses the all-interfaces script.
CMD ["npm", "run", "start:public"]
`;
}

export function createDockerignore(): string {
  return `node_modules
.resux
dist
.git
*.log
.env
.env.*
`;
}

/** The same three files a scaffold starts with, written through the functions the deploy command uses. */
export async function writeScaffoldDeploymentFiles(appRoot: string): Promise<void> {
  const files: Record<string, string> = {
    "DEPLOYMENT.md": createDeploymentGuide(),
    "Dockerfile": createDockerfile(),
    ".dockerignore": createDockerignore(),
  };
  for (const [relativePath, contents] of Object.entries(files)) {
    const file = path.join(appRoot, relativePath);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, contents, "utf8");
  }
}
