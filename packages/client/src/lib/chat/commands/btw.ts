import { commandRegistry } from './registry'

commandRegistry.register({
  name: 'btw',
  aliases: ['side'],
  requires: ['session'],
  description: 'Open a branched side chat in the right panel',
  takesArgument: true,
})
