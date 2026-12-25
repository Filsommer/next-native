export async function POST(request) {
  console.log('CARD', JSON.stringify(await request.json()))
  return new Response(null, { status: 204 })
}
