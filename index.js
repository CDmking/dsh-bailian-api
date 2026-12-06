/** Host half of the Bailian bundle; the provider row and the client form do the work. */
/**
 * Host half of @cdmking/dsh-bailian-api.
 *
 * Registers the native Bailian engine for one provider route, publishes the
 * route to the configurable-provider directory so Settings > Models shows it,
 * and keeps the row's settings section out of the auto-generated settings page
 * (the Models card is the surface for this route).
 */

export { Config } from './src/config.js'

import { normalizeConfig } from './src/config.js'
import { BailianAdapter } from './src/adapter.js'
import { discoverBailianModels } from './src/discovery.js'

export const name = 'dsh-bailian-api'
export const inject = ['llm']

/** Settings namespace this row's Models card writes; equals the Loader entry id. */
const SETTINGS_NS = 'bailian'

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin lifetime.
 * @param {unknown} config - the row's config, already parsed by Cordis; live
 *   fields are volatile references that update in place.
 */
export function apply(ctx, config) {
  const live = () => normalizeConfig(config)
  const adapter = new BailianAdapter({
    config: live,
    service: serviceName => ctx.get(serviceName),
    logger: ctx.logger,
  })
  // The Models card owns this route's fields; an auto settings page would only
  // repeat them in a generated form.
  ctx.inject(['settings'], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })

  const profile = live()
  if (ctx.llm.listProviders().some(info => info.id === profile.provider)) {
    ctx.logger?.warn?.(
      `dsh-bailian-api: provider route "${profile.provider}" is already served by another adapter, so the native engine stays dormant.`
      + ' Remove the other provider row to activate it.',
    )
    return
  }
  try {
    const registration = ctx.llm.registerAdapter([profile.provider], adapter)
    ctx.llm.registerConfigurableProviders([{
      provider: profile.provider,
      displayName: profile.displayName,
      settingsNs: SETTINGS_NS,
      settingsPath: [],
      defaultBaseURL: profile.baseURL,
      nativeAuth: { env: [profile.apiKeyEnv], oauth: false },
    }])
    // Settings > Models asks this route's namespace for the endpoint's model
    // list. The reply is candidate metadata only; the card still decides what
    // to write into this row's `models` field.
    ctx.effect(() => ctx.llm.registerModelDiscovery(SETTINGS_NS, (request, signal) => discoverBailianModels(request, {
      profile: live,
      resolveCredential: () => adapter.resolveCredential(live()),
      signal,
    })), 'dsh-bailian-api: model discovery')
    ctx.on('loader/volatile-update', () => {
      try {
        const next = live()
        if (next.provider !== profile.provider) registration.replace([next.provider])
      } catch (error) {
        ctx.logger?.warn?.('dsh-bailian-api: could not apply an updated provider profile: %o', error)
      }
    })
  } catch (error) {
    ctx.logger?.warn?.('dsh-bailian-api: could not register the provider route: %o', error)
  }
}
