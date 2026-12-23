// Library only. The caller provides a signer, an authenticated delivery
// capability and a bounded clock driver. No CLI, daemon or remote shell.
import {randomUUID} from 'node:crypto'
import {authenticated, checkEnvelope} from '../google-file.mjs'
import {DistributionOffline} from '../google.mjs'
import {digest,openOutbox,payloadDigest} from './google-outbox.mjs'
import {prepareSignedKeys} from './refresh-public-keys.mjs'

const minute = 60_000

function boundedStage() {
  async function stage(action, ms) {
    if (stage.work) throw new Error('Previous operation still draining')
    const controller = new AbortController()
    let timer
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(new Error('Timed out'))
      }, ms)
    })
    // Ignoring cancellation must not allow unbounded outstanding calls.
    const work = stage.work = Promise.resolve().then(() => action(controller.signal)).finally(() => {stage.work = null})
    try { return await Promise.race([work,timeout]) }
    finally { clearTimeout(timer) }
  }
  return stage
}

// A successful but unchanged fetch does not buy extra time. Bound backoff
// by the nearer of the local snapshot and the last acknowledged deadline.
function nextDelay(remaining, failures) {
  const retry = failures ? Math.min(5 * minute, 5000 * 2 ** Math.min(6, failures-1)) : 10 * minute
  if (remaining <= 0) return Math.min(retry, 30_000)
  const nearExpiry = remaining <= 30 * minute ? minute : 10 * minute
  return Math.max(1000, Math.min(retry, nearExpiry, Math.floor(remaining / 5)))
}

export function createDistributor({verifyKey, sign, deliver, initialBytes, outboxPath}) {
  // Seed from the independently enrolled snapshot. Never accept the service's
  // private checkpoint, a path, a source URL or a new pin over this channel.
  let bytes = Buffer.from(initialBytes)
  const initial = authenticated(bytes, verifyKey)
  let lastTime = Date.now(), running = false, failures = 0
  let expiry = initial.expiresAt, confirmedUntil = null, pending = false
  let earliest = expiry, prioritized = false
  const obtain = boundedStage(), transmit = boundedStage()
  if (!Number.isSafeInteger(lastTime) || initial.issuedAt > lastTime ||
      typeof sign !== 'function' || typeof deliver !== 'function') {
    throw new Error('Invalid distributor configuration')
  }
  function now() {
    const current = Date.now()
    if (!Number.isSafeInteger(current) || current < lastTime) throw new Error('Untrusted distribution clock')
    return lastTime = current
  }

  let version = initial.issuedAt, intent, savedTime = 0

  async function step() {
    const errors = []
    let acknowledged = false, renewed = false, urgent = false
    let fetched = false, signed = false, persisted = false, rejected = false
    let outbox
    function result() {
      const checked = now()
      if (checked >= expiry) {
        pending = false
        acknowledged = false
        errors.push('expired')
      }
      const remaining = Math.min(expiry,earliest) - checked
      failures = errors.length ? failures + 1 : 0
      const delay = nextDelay(remaining,failures)
      return {checked, fetched, signed, persisted, renewed, acknowledged, confirmedUntil,
        issuedAt:version, expiresAt:expiry, failures, errors,
        nextDelayMs:urgent ? Math.min(delay, 5000) : delay}
    }
    async function save(original,reservation,receipt) {
      persisted = false
      await outbox.save(original,reservation,receipt)
      savedTime = outbox.state.time
      persisted = !reservation
    }
    try {
      if (outboxPath !== undefined) {
        outbox = await openOutbox(outboxPath,verifyKey,now,{time:savedTime,bytes,issuedAt:version,intent})
        const state = outbox.state
        if (version !== state.issuedAt) {
          // A cold start has no earlier receipt. An expired enrollment must
          // not force every one-round invocation to skip the source.
          earliest = state.expiresAt
          prioritized = false
        }
        savedTime = state.time
        bytes = state.bytes
        version = state.issuedAt
        expiry = state.expiresAt
        intent = state.intent
        confirmedUntil = state.receipt?.expiresAt ?? null
        pending = !intent && !state.receipt && now() < expiry
        persisted = !intent
        if (confirmedUntil) earliest = expiry
      }
      const started = now()
      // One urgent retry per rotation. Don't let a short-lived enrollment
      // delay the first attempt to obtain a newer snapshot.
      urgent = pending && !prioritized && version !== initial.issuedAt &&
        expiry > started && earliest > started && earliest-started <= 15_000
      if (urgent) prioritized = true
      else try {
        const fresh = await obtain(signal => prepareSignedKeys({
          previous:bytes, verifyKey, sign:async payload => {
            signal.throwIfAborted()
            fetched = true
            if (outbox) {
              const {issuedAt,expiresAt} = JSON.parse(payload)
              if (intent && issuedAt <= intent.issuedAt) throw new Error('Unresolved signature')
              intent = {issuedAt,sha256:digest(payload)}
              pending = false
              confirmedUntil = null
              await save(bytes,intent,null)
              if (now() >= expiresAt) throw new Error('Expired signing intent')
            }
            signal.throwIfAborted()
            if (now()-started >= 10_000) throw new Error('Late signing request')
            return sign(payload, signal)
          },
        }), 10_000)
        fetched = true
        const received = now()
        if (received - started >= 10_000) throw new Error('Late snapshot')
        checkEnvelope(fresh.bytes,verifyKey,received)
        signed = !fresh.bytes.equals(bytes)
        if (intent && (!signed || fresh.issuedAt !== intent.issuedAt ||
            payloadDigest(fresh.bytes) !== intent.sha256)) {
          throw new Error('Unresolved signature')
        }
        if (outbox) {
          await save(fresh.bytes,null,null)
          intent = undefined
          confirmedUntil = null
        }
        renewed = signed
        if (renewed) prioritized = false
        bytes = fresh.bytes
        version = fresh.issuedAt
        expiry = fresh.expiresAt
        pending = true
      } catch (error) {
        errors.push('source-or-signer')
        if (outbox && (!persisted || intent || obtain.work)) throw error
        // Without a journal an independently supplied original has no receipt.
        // Retry it on transport failure only, never on malformed source data.
        if (error instanceof DistributionOffline) {
          if (confirmedUntil === null) pending = true
        } else rejected = true
      }

      if (outbox && pending && !rejected) await outbox.confirm()
      const sending = now()
      if (!rejected && pending && sending < expiry) {
        earliest = Math.min(earliest,expiry)
        const {issuedAt} = checkEnvelope(bytes,verifyKey,sending)
        const sha256 = digest(bytes)
        const timeout = Math.min(5000, expiry-sending)
        const requestId = randomUUID()
        try {
          const ack = await transmit(signal => deliver(Buffer.from(bytes),{requestId,signal}),timeout)
          if (ack?.requestId !== requestId || ack.issuedAt !== issuedAt || ack.expiresAt !== expiry ||
              ack.sha256 !== sha256 || now()-sending >= timeout) throw new Error('Invalid receipt')
          if (outbox) await save(bytes,null,{requestId,issuedAt,expiresAt:expiry,sha256})
          earliest = confirmedUntil = expiry
          prioritized = false
          pending = false
          acknowledged = true
        } catch (error) {
          errors.push('delivery-or-receipt')
          if (outbox && !persisted) throw error
        }
      }
      // Preserve observed expiry across restart, including when a valid
      // receipt arrived on time but its directory sync crossed the deadline.
      if (outbox && now() > savedTime && (!acknowledged || now() >= expiry)) {
        await save(bytes,null,outbox.state.receipt)
      }
    } catch (error) {
      if (outboxPath === undefined) throw error
      errors.push('outbox')
      persisted = false
      confirmedUntil = null
      acknowledged = false
    } finally {
      if (outbox) {
        // A timed-out adapter may still be active. Keep the process lock
        // until it drains, even though the caller already has its failure.
        const draining = [obtain.work,transmit.work].filter(Boolean)
        if (draining.length) void Promise.allSettled(draining).then(outbox.close)
        else outbox.close()
      }
    }
    return result()
  }

  // No implicit scheduling. Feedback contains no payload or exception.
  return async function run({rounds, wait, report}) {
    if (running || !Number.isSafeInteger(rounds) || rounds < 1 || rounds > 10_000 ||
        typeof wait !== 'function' || typeof report !== 'function') throw new Error('Invalid distribution run')
    running = true
    try {
      for (let i=0; i<rounds; i++) {
        const result = await step()
        const delay = result.nextDelayMs
        await report(result)
        if (i+1 < rounds) await wait(delay)
      }
    } finally { running = false }
  }
}
