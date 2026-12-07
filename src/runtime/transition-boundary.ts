// The attributes a transition boundary keeps for itself. Every other attribute written on the tag is an ordinary
// attribute of the element the boundary renders, so it belongs on that element: an id to target the group, a class
// to style it, data-* for tests and analytics. The client runtime splices this same string into its own source, so
// the two sides cannot drift.
export const TRANSITION_BOUNDARY_ATTRS =
  " name tag appear css type mode duration persisted key enter-from-class enter-active-class enter-to-class leave-from-class leave-active-class leave-to-class appear-from-class appear-active-class appear-to-class move-class ";

export function isTransitionBoundaryAttr(name: string): boolean {
  return name.startsWith("v-") || TRANSITION_BOUNDARY_ATTRS.includes(` ${name} `);
}
