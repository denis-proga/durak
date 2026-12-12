import { C } from './gamePresentation';

export default function StandingsTable({ standings, myPid }) {
  if (!standings.length) return null;
  return (
    <div style={{ margin: '4px 0 0' }}>
      <div
        style={{
          fontSize: 10,
          textTransform: 'uppercase',
          letterSpacing: 1,
          color: C.inkSoft,
          marginBottom: 7,
        }}
      >
        Погоны сессии
      </div>
      <div style={{ fontSize: 9.5, color: C.inkSoft, marginBottom: 8, lineHeight: 1.4 }}>
        Слева — подцепленный погон. В парном режиме лестница общая на команду:
        6 → 7 → 8 → 9 → 10 → В → Д → К → Т → дама пик.
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        {standings.map((row) => {
          const isMe = row.pid === myPid;
          return (
            <div
              key={row.pid}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '7px 10px',
                borderRadius: 9,
                background: isMe ? 'rgba(201,162,39,0.2)' : 'rgba(26,20,16,0.06)',
                border: `1px solid ${isMe ? C.gold : 'rgba(26,20,16,0.12)'}`,
              }}
            >
              {/* сам погон — карта, которую «прицепили» */}
              <div
                style={{
                  width: 26,
                  height: 34,
                  borderRadius: 4,
                  flexShrink: 0,
                  background: row.card ? '#FFFFFF' : 'rgba(26,20,16,0.07)',
                  border: `1.5px solid ${row.card ? '#B01E2E' : 'rgba(26,20,16,0.2)'}`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontFamily: "'Arial Black', Arial, sans-serif",
                  fontSize: row.card === '10' ? 11 : 14,
                  color: row.card ? '#B01E2E' : 'rgba(26,20,16,0.3)',
                }}
              >
                {row.card || '—'}
              </div>

              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: C.ink }}>
                  {row.name}
                  {isMe && <span style={{ fontSize: 9, color: C.inkSoft }}> · ты</span>}
                </div>
                <div style={{ fontSize: 10.5, color: row.level ? '#8C1F28' : C.inkSoft }}>
                  {row.rank}
                  {row.next && (
                    <span style={{ color: C.inkSoft }}> · далее {row.next}</span>
                  )}
                </div>
              </div>

              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 15, fontWeight: 800, color: C.ink, lineHeight: 1 }}>
                  {row.losses}
                </div>
                <div style={{ fontSize: 8.5, color: C.inkSoft }}>проигр.</div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
