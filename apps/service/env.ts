/** What the domain gets to work with, made from the settings. */
import type { Db } from '#core/db.ts'
import type { Env, ObjectStore } from '#core/types.ts'
import type { ServiceConfig } from './config.ts'
import { fileObjects } from './objects.ts'
import { s3Objects } from './objects-s3.ts'

const objectsFrom = ({ objectStore, objectKeys: k }: ServiceConfig): ObjectStore => {
  if (!k) return fileObjects(objectStore)
  const u = new URL(objectStore)
  return s3Objects({ endpoint: u.origin, bucket: u.pathname.slice(1), region: k.region, accessKeyId: k.id, secretAccessKey: k.secret })
}

export const envFrom = (config: ServiceConfig, db: Db): Env => ({
  db, objects: objectsFrom(config), now: () => new Date(), appOrigin: config.appOrigin, mcpResource: config.mcpResource, connectorMasterKey: config.connectorMasterKey,
  evalLimits: config.evalLimits, storageLimit: config.storageLimit, disclosureFloor: 5,
  orgCreation: config.orgCreation, lookupOffFor: config.lookupOffFor, schedulesOffFor: config.schedulesOffFor, toolList: config.toolList, orgLearning: config.orgLearning, platformFeedback: config.platformFeedback, keepDocuments: config.keepDocuments, team: config.team, commit: config.commit, maxOrgsPerPerson: config.maxOrgsPerPerson, ttl: { contextHours: 8, confirmMinutes: config.confirmTtlMinutes, ticketMinutes: config.downloadTtlMinutes, exportHours: config.exportHours },
  log: (event, fields = {}) => { console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields })) },
})
