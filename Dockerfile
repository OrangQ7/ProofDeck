FROM node:24-bookworm-slim
WORKDIR /opt/proofdeck
COPY --chown=node:node package.json package-lock.json .npmrc ./
RUN chown node:node /opt/proofdeck
USER node
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY --chown=node:node apps apps
COPY --chown=node:node examples examples
COPY --chown=node:node LICENSE NOTICE web.mjs ./
RUN npm run web:build
ENV PORT=8080
EXPOSE 8080
CMD ["node","--import","tsx","web.mjs","--serve"]
