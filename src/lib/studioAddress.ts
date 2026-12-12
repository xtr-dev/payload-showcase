/**
 * Where the fictional studio says it is. The site footer (through the seeded site settings) and
 * the footer of every email take the address from here, so they cannot drift apart.
 *
 * Kiln & Co. does not exist, so its address must not lead to a real door:
 *
 * - No street in the Netherlands is called Botenloodsweg ("boat shed road", after the shed the
 *   studio's own story starts in). Checked against the national address register (BAG, through
 *   the PDOK Locatieserver) in December 2026.
 * - The postcode ends in SD, one of the three letter pairs (SA, SD, SS) that Dutch postcodes
 *   leave out. The register has no postcode ending in any of them.
 * - Zandvoort is real, and stays: the homepage's texts and its dune photo are about that beach.
 *
 * tests/int/studio-address.int.spec.ts fails when the address the site used before, a real
 * street and a postcode in use, comes back.
 */
export const STUDIO_ADDRESS = {
  street: 'Botenloodsweg 12',
  postcode: '2042 SD',
  town: 'Zandvoort aan Zee',
} as const

/** The address as the site settings store it and the footer shows it: two lines. */
export const STUDIO_ADDRESS_LINES = `${STUDIO_ADDRESS.street}\n${STUDIO_ADDRESS.postcode} ${STUDIO_ADDRESS.town}`

/** The address on one line without the postcode, for the footer of an email. */
export const STUDIO_ADDRESS_SHORT = `${STUDIO_ADDRESS.street}, ${STUDIO_ADDRESS.town}`

/**
 * What the seed wrote into the site settings before the address became fictional. A database
 * kept from that version still holds these values; src/lib/keptData.ts replaces them at the next
 * start. The phone number had the area code of Zandvoort and Haarlem, and the Netherlands
 * reserves no numbers for fiction, so the studio now has none.
 */
export const FORMER_STUDIO_CONTACT = {
  address: 'Strandweg 12\n2042 AA Zandvoort aan Zee',
  phone: '+31 23 000 0000',
} as const
