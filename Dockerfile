FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY server ./server
# Shared event request validation used by the website and automation service.
COPY automation-platform/src/services/eventSchedule.js ./automation-platform/src/services/eventSchedule.js
# Group events and treasury code shared with the automation service (required by server/services).
COPY automation-platform/src/services/groupEventRegistration.js ./automation-platform/src/services/groupEventRegistration.js
COPY automation-platform/src/services/groupTreasuryCatalog.js ./automation-platform/src/services/groupTreasuryCatalog.js
COPY automation-platform/src/services/groupTreasuryTerritoryProof.js ./automation-platform/src/services/groupTreasuryTerritoryProof.js
COPY public ./public
COPY landing ./landing
COPY mydinos ./mydinos

# Syntax errors must fail the image build, not the production application startup.
RUN node --check server/index.js

ENV NODE_ENV=production
ENV PORT=3000
VOLUME ["/app/data"]

EXPOSE 3000
CMD ["node", "server/index.js"]
