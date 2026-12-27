# An empty /data owned by 568, the "apps" user on TrueNAS.
FROM --platform=$BUILDPLATFORM node:24-alpine AS data
RUN mkdir /data && chown 568:568 /data

FROM node:24-alpine
WORKDIR /app
COPY package.json server.js ./
COPY public ./public
COPY questions ./questions
COPY --from=data --chown=568:568 /data /data
ENV IN_DOCKER=1 DATA_DIR=/data PORT=3333
USER 568:568
VOLUME /data
EXPOSE 3333
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s CMD wget -qO /dev/null http://127.0.0.1:3333/buzz || exit 1
CMD ["node", "server.js"]
