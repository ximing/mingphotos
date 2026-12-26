// Display built-in pictures directly, including in the SDK's desktop previewer.
export function sampleImage(n: number): Resource {
  if (n === 1) return $rawfile('scene1.jpg')
  if (n === 2) return $rawfile('scene2.jpg')
  if (n === 3) return $rawfile('scene3.jpg')
  if (n === 4) return $rawfile('scene4.jpg')
  if (n === 5) return $rawfile('scene5.jpg')
  return $rawfile('scene6.jpg')
}
