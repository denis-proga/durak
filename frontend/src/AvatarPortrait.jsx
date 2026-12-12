export default function AvatarPortrait({ char }) {
  return (
    <img
      width="44"
      height="44"
      alt=""
      src={import.meta.env.BASE_URL + 'avatars/' + char.id + '.webp'}
      style={{ borderRadius: '50%', objectFit: 'cover', background: char.shirt }}
    />
  );
}
