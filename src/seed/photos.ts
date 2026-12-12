/**
 * The photographs in the demo data. The files live in `src/seed/photos/`, already cropped to the
 * frame they are shown in and encoded as WebP, so the seed needs no network access and nothing is
 * hotlinked. The seed uploads them to the `media` collection, which generates the smaller sizes.
 *
 * Every photo comes from Unsplash and is used under the Unsplash License
 * (https://unsplash.com/license), not under this repository's MIT licence. CREDITS.md lists the
 * same files for readers of the repository; `/credits` shows this list on the site. An
 * integration test fails when the three get out of step.
 */
export interface SeedPhoto {
  /** File name in `src/seed/photos/`, and the name the media collection stores it under. */
  file: string
  /** One sentence describing what the photo shows, written for the page it appears on. */
  alt: string
  /** Where on the site the photo is used, for the credits page. */
  usedOn: string
  photographer: string
  /** The photographer's Unsplash profile. */
  profileUrl: string
  /** The photo's page on Unsplash. */
  sourceUrl: string
}

const unsplash = (
  file: string,
  usedOn: string,
  alt: string,
  photographer: string,
  username: string,
  photoPath: string,
): SeedPhoto => ({
  file,
  alt,
  usedOn,
  photographer,
  profileUrl: `https://unsplash.com/@${username}`,
  sourceUrl: `https://unsplash.com/photos/${photoPath}`,
})

export const PHOTOS = {
  heroA: unsplash(
    'hero-wheel-and-tools.webp',
    'Homepage hero',
    'A bowl of metal ribs and scrapers and a sponge beside a spinning pottery wheel, seen from above.',
    'Taylor Heery',
    'taylorheeryphoto',
    'pottery-wheel-with-clay-and-tools-ZSgWcW70cTs',
  ),
  heroB: unsplash(
    'hero-first-bowl.webp',
    'Homepage hero, variant B of the A/B test',
    'A potter in an olive apron, seen from behind, shaping a small bowl on the wheel.',
    'Laura Tommasina',
    'lauratommphoto',
    'woman-shaping-clay-on-a-pottery-wheel-Wksd6I6mSkw',
  ),
  aboutShelves: unsplash(
    'about-drying-shelves.webp',
    'Homepage, “The studio”',
    'Unglazed bowls drying in a row on rough wooden shelves.',
    'lei qian',
    'easonjojo',
    'several-ceramic-bowls-displayed-on-wooden-shelves-HxKtKdYZnNc',
  ),
  aboutDunes: unsplash(
    'about-zandvoort-dunes.webp',
    'Homepage, “The studio”',
    'A sandy path along a post fence and dune grass, leading down to the beach at Zandvoort.',
    'Eugenia Pan’kiv',
    'eugenivy_now',
    'a-sandy-beach-with-a-fence-34f6snmYjFI',
  ),
  wheelThrowing: unsplash(
    'workshop-wheel-throwing.webp',
    'Workshop: Wheel Throwing for Beginners',
    'A hand pressing into a wide, shallow bowl of wet clay spinning on the wheel.',
    'Tuan Nguyen',
    'tuan0_12',
    'hands-shaping-clay-on-a-pottery-wheel-_g41T51ECR4',
  ),
  wheelCourse: unsplash(
    'workshop-wheel-course.webp',
    'Workshop: Six-Week Wheel Course',
    'Two hands pressing a sponge into a clay bowl turning on the wheel.',
    'Laura Tommasina',
    'lauratommphoto',
    'hands-shaping-clay-on-a-pottery-wheel-5fO9grtkVYo',
  ),
  handBuilding: unsplash(
    'workshop-hand-building.webp',
    'Workshop: Hand-Building',
    'A potter’s hands rolling a coil of clay on a canvas-covered table, behind three unglazed pots.',
    'Vitaly Gariev',
    'silverkblack',
    'a-potter-works-on-his-clay-pieces-O4NtkBvcWeQ',
  ),
  glazeLab: unsplash(
    'workshop-glaze-lab.webp',
    'Workshop: Glaze Lab',
    'A hand brushing blue and green glaze onto the inside of an unfired cup.',
    'Pew Nguyen',
    'nguyentrungnguyen',
    'a-person-painting-a-bowl-with-a-brush-ZgO_ohK2V6A',
  ),
  mugsHandles: unsplash(
    'workshop-mugs-handles.webp',
    'Workshop: Mugs & Handles',
    'Unfired hand-built cups with looped and twisted handles, stacked on saucers and seen from above.',
    'Raymond Petrik',
    'raymondpetrik',
    'a-bunch-of-cups-that-are-sitting-on-a-table-bhqhtaecgx4',
  ),
  advancedThrowing: unsplash(
    'workshop-advanced-throwing.webp',
    'Workshop: Advanced Throwing',
    'Two clay-covered hands narrowing the neck of a round jar on a spinning wheel.',
    'SwapnIl Dwivedi',
    'momentance',
    'person-molding-vase-w46tRF64qNc',
  ),
  mug: unsplash(
    'shop-kc-mug.webp',
    'Shop: Speckled mug',
    'A cream stoneware mug with green speckles and a looped handle, a spoon standing in it.',
    'Andreas Haslinger',
    'andreas_haslinger',
    'speckled-ceramic-mug-on-marble-qX7tgapreJU',
  ),
  plate: unsplash(
    'shop-kc-plate-1.webp',
    'Shop: Ochre serving plate',
    'A stoneware dish seen from above, glazed ochre with pale blue pooled in the centre and a dark green rim.',
    'Lynnsey Schneider',
    'lynnseys',
    'brown-round-plate-on-white-textile-pP1hJErzGBw',
  ),
  vase: unsplash(
    'shop-kc-vase.webp',
    'Shop: Kiln-door vase',
    'Three hand-built vases in unglazed cream clay standing on a plinth.',
    'Yana Hurska',
    'yana_hurska',
    '3-brown-clay-vases-on-white-concrete-table-zeGT9j4ltRA',
  ),
  tools: unsplash(
    'shop-kc-tools.webp',
    'Shop: Trimming tool set',
    'Fingers steadying the rim of a clay jug while a metal trimming tool shapes its spout.',
    'Raymond Petrik',
    'raymondpetrik',
    'a-person-using-a-knife-to-cut-a-piece-of-pottery-Gc6-JR_23oQ',
  ),
  clay: unsplash(
    'shop-kc-clay-5.webp',
    'Shop: Stoneware clay 5 kg',
    'Six wedged lumps of grey stoneware clay on a sheet of plastic.',
    'Jonathan Cosens Photography',
    'jcosens',
    'six-small-clay-balls-on-a-yellow-surface-xVze81YujRQ',
  ),
  membership: unsplash(
    'membership-studio-wheel.webp',
    'Membership',
    'A small pot on a potter’s wheel, with wooden ribs, metal scrapers and a sponge laid out in front of it.',
    'Alexandra Slo',
    'alexandraslow',
    'a-potters-wheel-surrounded-by-pottery-and-other-items-ZBJhixjB2XY',
  ),
  giftCards: unsplash(
    'gift-cards-wrapped-gift.webp',
    'Gift cards',
    'A gift wrapped in brown paper with a sprig of fir taped to it.',
    'Fiona Murray-deGraaff',
    'fionamurrayphoto',
    'a-present-wrapped-in-brown-paper-with-a-green-plant-on-it-u5qXif_tEgI',
  ),
} as const satisfies Record<string, SeedPhoto>

export type PhotoKey = keyof typeof PHOTOS
