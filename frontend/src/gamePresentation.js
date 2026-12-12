import { useState, useEffect } from 'react';

export function useTransientError(error, duration) {
  const [expired, setExpired] = useState(null);
  useEffect(() => {
    if (!error || error.fatal) return undefined;
    const timer = setTimeout(() => setExpired(error), duration);
    return () => clearTimeout(timer);
  }, [error, duration]);
  return error === expired ? null : error;
}

export const C = {
  felt: '#0B3D2E',
  feltDark: '#062A1E',
  wood: '#2B1B12',
  woodLight: '#4A3220',
  gold: '#C9A227',
  goldLight: '#E6C766',
  parchment: '#F3E9D2',
  parchmentDark: '#E4D6B0',
  crimson: '#8C1F28',
  ink: '#1A1410',
  inkSoft: '#3A2C22',
};

export function useViewport() {
  const [vp, setVp] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1024,
    h: typeof window !== 'undefined' ? window.innerHeight : 768,
  }));
  useEffect(() => {
    const onResize = () => setVp({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);
  const isMobile = vp.w < 700;
  const isShort = vp.h < 520; // телефон в горизонтальной ориентации
  return { ...vp, isMobile, isShort };
}

export const CHARACTERS = [
  {
    id: 'amir',
    name: 'Амир',
    origin: 'Нигерия',
    gender: 'm',
    eye: '#3A2415',
    skin: '#5A3620',
    hair: '#171008',
    hairStyle: 'afro',
    shirt: '#1F7A5C',
    accent: '#E8B33D',
  },
  {
    id: 'mei',
    name: 'Мэй',
    origin: 'Китай',
    gender: 'f',
    eye: '#2E1F14',
    skin: '#E8C49A',
    hair: '#12100E',
    hairStyle: 'long',
    shirt: '#8C1F3D',
    accent: '#E9DCC3',
  },
  {
    id: 'oksana',
    name: 'Оксана',
    origin: 'Украина',
    gender: 'f',
    eye: '#4F7A8C',
    skin: '#EBC6A4',
    hair: '#C9A227',
    hairStyle: 'braid',
    shirt: '#F2EBDD',
    accent: '#C4342F',
  },
  {
    id: 'jack',
    name: 'Джек',
    origin: 'США',
    gender: 'm',
    eye: '#3E6B4A',
    skin: '#D9A87C',
    hair: '#6B4423',
    hairStyle: 'short',
    shirt: '#2C4A7A',
    accent: '#D6D3CB',
  },
  {
    id: 'lukas',
    name: 'Лукас',
    origin: 'Германия',
    gender: 'm',
    eye: '#5B87A8',
    skin: '#EBCDAE',
    hair: '#D6C08A',
    hairStyle: 'short',
    shirt: '#3D4A52',
    accent: '#9BA6AD',
  },
  {
    id: 'lucia',
    name: 'Лусия',
    origin: 'Испания',
    gender: 'f',
    eye: '#3B2517',
    skin: '#C99B6E',
    hair: '#2B1B12',
    hairStyle: 'bun',
    shirt: '#B8342B',
    accent: '#E8B33D',
  },
];


export const primaryButton = {
  width: '100%',
  padding: 13,
  borderRadius: 10,
  border: 'none',
  background: `linear-gradient(145deg, ${C.goldLight}, ${C.gold})`,
  color: C.ink,
  fontWeight: 700,
  fontSize: 15,
  fontFamily: "'Inter', sans-serif",
  cursor: 'pointer',
  boxShadow: '0 6px 16px rgba(201,162,39,0.45)',
};
