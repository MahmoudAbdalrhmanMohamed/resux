# syntax=docker/dockerfile:1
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
RUN --mount=type=secret,id=resux_halal_report_signing_secret \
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
CMD ["npm", "run", "start"]
