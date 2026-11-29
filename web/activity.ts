import { element } from './common'
import type { Change, Player } from './types'

const timeFormat = new Intl.DateTimeFormat('pl', { dateStyle: 'short', timeStyle: 'short' })
export const actionName = { create: 'Dodano', update: 'Edytowano', delete: 'Usunięto', restore: 'Przywrócono' }

export function playerBadge(name: string, color: string) {
  const badge = element('span', 'player-badge', name)
  badge.style.setProperty('--actor-color', color)
  return badge
}

export function activityHeading(event: Change, player: Player, subject?: string) {
  const heading = element('span', 'activity-heading')
  const time = element('time', 'muted', timeFormat.format(new Date(event.at)))
  time.dateTime = event.at
  const label = subject ?? actionName[event.action]
  heading.append(playerBadge(player.name, player.color))
  if (label) heading.append(element('strong', '', label))
  heading.append(time)
  return heading
}
