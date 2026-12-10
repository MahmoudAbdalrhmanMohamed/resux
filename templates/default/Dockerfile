# syntax=docker/dockerfile:1
FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
# The secret is optional: a build without it produces an unsigned report and the server still starts, which is what a
# plain docker build does. Passing it signs the report, and then the container needs the same secret at run time or it
# refuses to start. BuildKit mounts it for this step only, so it never reaches a layer or image history:
#   docker build --secret id=resux_halal_report_signing_secret,src=./.halal-secret -t resux-app .
RUN --mount=type=secret,id=resux_halal_report_signing_secret \
    RESUX_HALAL_REPORT_SIGNING_SECRET="$(cat /run/secrets/resux_halal_report_signing_secret)" npm run build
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
