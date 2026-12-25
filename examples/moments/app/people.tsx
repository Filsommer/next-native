export const people = [
  ["alex", "Alex Rivera", "/face-0.jpg"],
  ["ines.rocha", "Inês Rocha", "/face-5.jpg"],
  ["joao.films", "João Melo", "/face-2.jpg"],
  ["annaklein", "Anna Klein", "/face-1.jpg"],
  ["milesfromhere", "Miles Evans", "/face-6.jpg"],
  ["maya.studio", "Maya Lewis", "/face-3.jpg"],
  ["felixdaily", "Felix Hart", "/face-4.jpg"],
  ["sofia.jpg", "Sofia Costa", "/face-7.jpg"],
  ["studio.nami", "Nami", "/kyoto.jpg"],
  ["slow.mornings", "Slow Mornings", "/coffee.jpg"],
  ["cooper", "Cooper", "/dog.jpg"],
  ["outthere", "Out There", "/alps.jpg"],
].map(([id, name, photo]) => ({ id, name, photo }));

export function Avatar({ user, size = 36 }: { user: number; size?: number }) {
  return (
    <img
      className="avatar"
      width={size}
      height={size}
      style={{ width: size, height: size, borderRadius: size / 2 }}
      src={people[user].photo}
      alt=""
    />
  );
}
