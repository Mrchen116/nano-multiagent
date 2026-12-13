import type { ReactNode } from "react";

/** Reuse the assistant's own portrait in the illustrated cover. */
export function AgentCover({ portrait, children }: { portrait: ReactNode; children: ReactNode }) {
  return (
    <div className="agent-cover">
      <div className="agent-cover-copy">{children}</div>
      <div className="agent-landscape" aria-hidden="true">
        <svg viewBox="0 0 350 186" preserveAspectRatio="xMaxYMax meet" fill="none">
          <circle cx="275" cy="78" r="53" fill="#FFD77E" />
          <g fill="#fff" opacity=".95">
            <path d="M79 64a15 15 0 0 1 17-14 22 22 0 0 1 43 1 15 15 0 0 1 19 13z" />
            <path d="M289 90a13 13 0 0 1 12-12 17 17 0 0 1 33-1 14 14 0 0 1 16 13z" />
          </g>
          <path d="M0 186Q138 150 201 121T350 97V186" fill="#D5CAFF" />
          <path d="M12 186Q95 102 200 139T350 146V186" fill="#B7A6EE" />
          <path d="M41 186Q155 149 205 150T350 113V186" fill="#9680D9" />
          <path d="M108 186Q187 141 233 154T350 166V186" fill="#755BBC" />
          <g stroke="#74619C" strokeWidth="2.6" strokeLinecap="round">
            <path d="M158 35q7-2 10 5 2-8 9-9m-46 56q6-2 9 4 1-7 8-8" />
          </g>
          {[
            [106, 158],
            [300, 141],
            [322, 156],
            [149, 169],
            [273, 171],
            [68, 176],
          ].map(([x, y], i) => (
            <g key={x} transform={`translate(${x} ${y}) scale(${i % 2 ? 0.65 : 1})`}>
              <path d="M0 1q4 9 0 17m1-6 6-3" stroke="#574392" strokeWidth="2" />
              {[0, 72, 144, 216, 288].map((a) => (
                <ellipse
                  key={a}
                  rx="3"
                  ry="5"
                  cy="-5"
                  transform={`rotate(${a})`}
                  fill={i % 3 ? "#FFE783" : "#FFFDF8"}
                />
              ))}
              <circle r="3.4" fill="#F5A038" />
            </g>
          ))}
        </svg>
        <div className="agent-cover-face">
          {portrait}
        </div>
      </div>
    </div>
  );
}
