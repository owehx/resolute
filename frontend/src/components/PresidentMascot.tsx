/** The Oval Office, in miniature: the President at the Resolute desk, flags behind. */
import { Canvas, useThree } from '@react-three/fiber'
import { useEffect } from 'react'
import { Figure, Flags, type SeatState } from './Chamber'

function Aim() {
  const camera = useThree((s) => s.camera)
  useEffect(() => {
    camera.lookAt(0, 1.05, -0.2)
  }, [camera])
  return null
}

export function PresidentMascot({
  state = 'idle',
  className,
  active = true,
}: {
  state?: SeatState
  className?: string
  active?: boolean
}) {
  return (
    <div className={className}>
      <Canvas shadows dpr={[1, 2]} frameloop={active ? 'always' : 'never'} camera={{ position: [0, 1.7, 4.3], fov: 30 }}>
        <Aim />
        <color attach="background" args={['#f1f0ee']} />
        <hemisphereLight args={['#ffffff', '#d9d4cc', 1.3]} />
        <directionalLight position={[2.5, 5, 4]} intensity={1.5} castShadow shadow-mapSize={[1024, 1024]} shadow-radius={5} />
        <directionalLight position={[-3, 3, 2]} intensity={0.4} />

        <mesh rotation-x={-Math.PI / 2} receiveShadow>
          <circleGeometry args={[12, 64]} />
          <meshStandardMaterial color="#ebe9e5" roughness={1} />
        </mesh>
        <Figure pose={{ pos: [0, 0, -0.42], rot: 0 }} seed="potus" tie="#c8102e" suit="#1b2236" skinIndex={0} hairIndex={4} state={state} label="POTUS" title="The President" pin hideLabel />

        {/* The Resolute desk */}
        <group position={[0, 0, 0.2]}>
          <mesh position={[0, 0.79, 0]} castShadow receiveShadow>
            <boxGeometry args={[1.9, 0.07, 0.8]} />
            <meshStandardMaterial color="#5a3a26" roughness={0.45} />
          </mesh>
          <mesh position={[0, 0.39, 0.03]} castShadow>
            <boxGeometry args={[1.82, 0.74, 0.7]} />
            <meshStandardMaterial color="#6f4a33" roughness={0.55} />
          </mesh>
          <mesh position={[0, 0.42, 0.385]}>
            <circleGeometry args={[0.2, 48]} />
            <meshStandardMaterial color="#c9a85a" metalness={0.5} roughness={0.35} />
          </mesh>
          {[-0.62, 0.62].map((x) => (
            <mesh key={x} position={[x, 0.42, 0.385]}>
              <planeGeometry args={[0.42, 0.56]} />
              <meshStandardMaterial color="#5e3e2a" roughness={0.6} />
            </mesh>
          ))}
          <mesh position={[0.55, 0.835, 0.05]} rotation-y={-0.2} castShadow>
            <boxGeometry args={[0.3, 0.02, 0.4]} />
            <meshStandardMaterial color="#3d4a63" roughness={0.9} />
          </mesh>
          <mesh position={[-0.6, 0.86, -0.1]} castShadow>
            <cylinderGeometry args={[0.05, 0.05, 0.08, 20]} />
            <meshStandardMaterial color="#c9a85a" metalness={0.4} roughness={0.35} />
          </mesh>
        </group>

        <Flags position={[-1.25, 0, -0.9]} />
        <group position={[1.25, 0, -0.9]} scale={[-1, 1, 1]}>
          <Flags position={[0, 0, 0]} />
        </group>
      </Canvas>
    </div>
  )
}
