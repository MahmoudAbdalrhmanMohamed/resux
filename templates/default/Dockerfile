# syntax=docker/dockerfile:1
FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
# The production build signs the Halal report and the production server verifies it, so the build needs the same secret
# the runtime gets. BuildKit mounts it for this step only, so it never reaches a layer or the image history:
#   docker build --secret id=resux_halal_report_signing_secret,src=./.halal-secret -t resux-app .
RUN --mount=type=secret,id=resux_halal_report_signing_secret,required=true \
    RESUX_HALAL_REPORT_SIGNING_SECRET="$(cat /run/secrets/resux_halal_report_signing_secret)" npm run build
RUN npm prune --omit=dev

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
# The image ships the node user's own files and runs as that user, so the server never needs a writable layer or root:
# a container that runs as root turns any write bug into a write to the host's mounted volumes.
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 3000
CMD ["npm", "run", "start"]
