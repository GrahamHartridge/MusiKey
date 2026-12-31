# a virtual MIDI keyboard: plays note numbers read from stdin
import ctypes as C,sys
a=C.CDLL('libasound.so.2');h=C.c_void_p();assert a.snd_seq_open(C.byref(h),b'default',3,0)==0
a.snd_seq_set_client_name(h,b'Test Keyboard');p=a.snd_seq_create_simple_port(h,b'Keys',(1<<0)|(1<<5),(1<<1)|(1<<20));assert p>=0
class E(C.Structure): _fields_=[('type',C.c_ubyte),('flags',C.c_ubyte),('tag',C.c_ubyte),('queue',C.c_ubyte),('time',C.c_uint*2),('src',C.c_ubyte*2),('dst',C.c_ubyte*2),('data',C.c_ubyte*12)]
print('ready',flush=True)
for l in sys.stdin:
    for n in map(int,l.split()):
        for t,v in((6,80),(7,0)):
            e=E();e.type=t;e.queue=253;e.src[1]=p;e.dst[0]=254;e.dst[1]=253;e.data[1]=n;e.data[2]=v
            r=a.snd_seq_event_output_direct(h,C.byref(e))
            if r<0: print('err',r,flush=True)
