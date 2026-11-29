export const playerLayerId = 'players'
export const playerLayer = { id: playerLayerId, name: 'Warstwa graczy' }
export const featureLayerId = (feature) => feature.layerId ?? playerLayerId
export const markerIcons = {
  classic: 'Klasyczna',
  bastion: 'Bastion',
  danger: 'Zagrożenie',
  supplies: 'Zapasy',
  tech: 'Technika',
  gate: 'Wrota',
  medic: 'Pomoc medyczna',
  signal: 'Nadajnik',
  target: 'Cel',
}
export const shapeNames = { pin: 'Pinezka', route: 'Trasa', area: 'Obszar', rectangle: 'Prostokąt', text: 'Tekst' }
