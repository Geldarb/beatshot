// Static content definitions: heroes, guns, upgrade trees, meta upgrades. Pure data (could be shared with a server later).

export const GUNS = {
  pistol:  { id: 'pistol',  name: 'PULSE PISTOL', dmg: 20, interval: 0.19, pellets: 1, spread: 0,    streakX: 4, bonus: 'ricochet to a nearby enemy', auto: false, range: 60 },
  smg:     { id: 'smg',     name: 'STUTTER SMG',  dmg: 9,  interval: 0.085, pellets: 1, spread: 0.025, streakX: 8, bonus: 'shock burst hits nearby enemies', auto: true, range: 50 },
  shotgun: { id: 'shotgun', name: 'BASS SHOTGUN', dmg: 8,  interval: 0.75, pellets: 7, spread: 0.11, streakX: 3, bonus: 'blast knocks enemies back and stuns', auto: false, range: 22 },
  rail:    { id: 'rail',    name: 'LASER RAIL',   dmg: 55, interval: 0.9,  pellets: 1, spread: 0,    streakX: 2, bonus: 'piercing beam hits everything in line', auto: false, range: 80 },
};

export const PERKS = {
  overcharge: { id: 'overcharge', name: 'Overcharge', desc: 'Every 6th on-beat shot fires an extra bolt at the nearest enemy.' },
  echochamber: { id: 'echochamber', name: 'Echo Chamber', desc: 'Weak-spot kills release a shockwave that damages nearby enemies.' },
};

export const HEROES = {
  riff: {
    id: 'riff', name: 'RIFF', role: 'Aggressive gunner', color: '#ff3fd0',
    passive: { name: 'Overdrive', desc: 'Fire rate +25% while combo is 10+.' },
    primary: { name: 'Bass Drop', desc: 'Throw a grenade that detonates on the next beat.', cd: 8 },
    secondary: { name: 'Amp Up', desc: 'For 6s every shot counts as on-beat.', cd: 18 },
    trees: {
      primary: { name: 'Bass Drop', nodes: [
        { name: 'Bigger Drop', desc: '+30% blast radius', max: 3 },
        { name: 'Cluster', desc: 'Splits into 2 extra bomblets', max: 1 },
        { name: 'Stun Bass', desc: 'Blast stuns enemies for 1.5s', max: 1 } ] },
      secondary: { name: 'Amp Up', nodes: [
        { name: 'Long Jam', desc: '+2s duration', max: 3 },
        { name: 'Leech Amp', desc: 'On-beat hits during Amp Up heal 2', max: 1 },
        { name: 'Instant Reload', desc: 'Amp Up resets ability cooldowns by 3s', max: 1 } ] },
      passive: { name: 'Overdrive', nodes: [
        { name: 'Warm Up', desc: 'Overdrive starts at combo 8 / 6 / 4', max: 3 },
        { name: 'Hot Streak', desc: '+8% crit damage per rank', max: 3 },
        { name: 'Encore', desc: 'Streak bonus triggers 1 shot sooner', max: 1 } ] },
    },
  },
  echo: {
    id: 'echo', name: 'ECHO', role: 'Agile crit sniper', color: '#3ff0ff',
    passive: { name: 'Lock-On', desc: 'On-beat weak-spot hits mark enemies: marked take +25% damage.' },
    primary: { name: 'Phase Dash', desc: 'Blink forward, leave a decoy that pulls enemies.', cd: 7 },
    secondary: { name: 'Delay', desc: 'Your shots repeat as ghost echoes one beat later.', cd: 16 },
    trees: {
      primary: { name: 'Phase Dash', nodes: [
        { name: 'Quick Phase', desc: '-15% cooldown per rank', max: 3 },
        { name: 'Decoy Blast', desc: 'Decoy explodes when it fades', max: 1 },
        { name: 'Ghost Step', desc: '+0.5s invulnerability after blinking', max: 2 } ] },
      secondary: { name: 'Delay', nodes: [
        { name: 'Long Delay', desc: '+2s duration', max: 3 },
        { name: 'Echo Crit', desc: 'Echoes can crit on the beat', max: 1 },
        { name: 'Double Echo', desc: 'Echoes repeat twice', max: 1 } ] },
      passive: { name: 'Lock-On', nodes: [
        { name: 'Deep Mark', desc: 'Marked enemies take +10% more per rank', max: 3 },
        { name: 'Spread Mark', desc: 'Killing a marked enemy marks the nearest', max: 1 },
        { name: 'Siphon', desc: 'Hitting marked enemies heals 1', max: 1 } ] },
    },
  },
  kick: {
    id: 'kick', name: 'KICK', role: 'Tank / bruiser', color: '#ffb347',
    passive: { name: 'Metronome', desc: 'Shield regenerates on every 4th beat.' },
    primary: { name: 'Pulse Wall', desc: 'A barrier that blocks enemy shots and pulses damage.', cd: 14 },
    secondary: { name: 'Subwoofer', desc: 'Slam that damages, slows and pulls nearby enemies.', cd: 10 },
    trees: {
      primary: { name: 'Pulse Wall', nodes: [
        { name: 'Wide Wall', desc: '+25% wall width per rank', max: 2 },
        { name: 'Reflector', desc: 'Blocked shots are reflected as damage', max: 1 },
        { name: 'Long Wall', desc: '+2s duration', max: 3 } ] },
      secondary: { name: 'Subwoofer', nodes: [
        { name: 'Heavy Bass', desc: '+30% slam damage per rank', max: 3 },
        { name: 'Stun Slam', desc: 'Slam stuns for 1.5s', max: 1 },
        { name: 'Deep Pull', desc: '+40% slam radius', max: 1 } ] },
      passive: { name: 'Metronome', nodes: [
        { name: 'Strong Beat', desc: '+3 shield regen per rank', max: 3 },
        { name: 'Overshield', desc: 'Shield can exceed max by 25', max: 1 },
        { name: 'Thorns', desc: 'Attackers take 15 damage', max: 1 } ] },
    },
  },
};

// Generic stat boosts that can appear in the 1-of-3 upgrade picks.
export const STAT_UPGRADES = [
  { id: 'dmg', name: 'Louder Hits', desc: '+15% gun damage', kind: 'stat' },
  { id: 'rate', name: 'Fast Tempo', desc: '+12% fire rate', kind: 'stat' },
  { id: 'hp', name: 'Extra Speaker', desc: '+20 max health and heal 20', kind: 'stat' },
  { id: 'speed', name: 'Quick Feet', desc: '+10% move speed', kind: 'stat' },
  { id: 'dash', name: 'Slipstream', desc: '-20% dash cooldown', kind: 'stat' },
  { id: 'crit', name: 'Sharp Ear', desc: '+15% on-beat crit damage', kind: 'stat' },
];

// Meta progression (saved in localStorage)
export const CHIP_UPGRADES = [
  { id: 'vitality', name: 'Vitality', desc: '+8 max health per level', max: 5, cost: l => 20 + l * 15 },
  { id: 'power', name: 'Power', desc: '+4% gun damage per level', max: 5, cost: l => 25 + l * 20 },
  { id: 'pockets', name: 'Deep Pockets', desc: 'Start each run with 10 Beat Chips per level', max: 3, cost: l => 30 + l * 20 },
];
export const CHIP_UNLOCKS = [
  { id: 'smg', name: 'STUTTER SMG', desc: 'Can be your starting gun', cost: 40 },
  { id: 'shotgun', name: 'BASS SHOTGUN', desc: 'Can be your starting gun', cost: 60 },
  { id: 'rail', name: 'LASER RAIL', desc: 'Can be your starting gun', cost: 90 },
  { id: 'overcharge', name: 'Perk: Overcharge', desc: 'Rare rhythm perk can drop', cost: 50 },
  { id: 'echochamber', name: 'Perk: Echo Chamber', desc: 'Rare rhythm perk can drop', cost: 50 },
];
// Hero talent trees (Resonance): 4 talents per hero, 3 levels each
export const TALENTS = {
  riff: [
    { id: 'dmg', name: 'Amp Power', desc: '+5% damage per level' },
    { id: 'cd', name: 'Quick Riff', desc: '-6% ability cooldowns per level' },
    { id: 'bass', name: 'Heavy Bass', desc: '+15% Bass Drop damage per level' },
    { id: 'combo', name: 'Crowd Hype', desc: 'Combo survives 1 extra miss at level 3' } ],
  echo: [
    { id: 'dmg', name: 'Fine Tuning', desc: '+5% damage per level' },
    { id: 'cd', name: 'Quick Echo', desc: '-6% ability cooldowns per level' },
    { id: 'weak', name: 'Perfect Pitch', desc: '+10% weak-spot damage per level' },
    { id: 'speed', name: 'Light Step', desc: '+4% move speed per level' } ],
  kick: [
    { id: 'hp', name: 'Sub Body', desc: '+10 max health per level' },
    { id: 'cd', name: 'Quick Kick', desc: '-6% ability cooldowns per level' },
    { id: 'shield', name: 'Thick Shield', desc: '+10 max shield per level' },
    { id: 'dmg', name: 'Big Beat', desc: '+5% damage per level' } ],
};
export const TALENT_COST = l => 10 + l * 10;
